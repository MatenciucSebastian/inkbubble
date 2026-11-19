// Inkbubble server: serves the web UI over HTTP and runs every Room over WebSockets, all on one port,
// in a single-threaded poll() loop.
// Build: make        Run: ./inkbubble [port] [web_dir]      (defaults: 8080, ./web)
//
// HTTP:  GET /ws/<room id>   WebSocket upgrade into that Room (protocol in room.hpp)
//        GET /rooms          one "ROOM <id> <members>" line per open Room, for the Lobby
//        GET anything else   a file from web_dir; paths without an extension get index.html (app routes)
#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <cctype>
#include <cerrno>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <map>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include "room.hpp"
#include "ws.hpp"

static const size_t MAX_CONNS = 256;
static const size_t MAX_ROOMS = 32;
static const size_t MAX_MESSAGE = 64 * 1024;    // largest WebSocket message we accept
static const size_t MAX_REQUEST = 8 * 1024;     // largest HTTP request head
static const size_t MAX_BACKLOG = 16 << 20;     // unsent bytes before a slow client is dropped (> one full Board)
static const int ROOM_TTL = 600;                // seconds an empty Room is kept, so a refresh doesn't wipe it
static const int PING_EVERY = 25, WS_IDLE = 60, HTTP_IDLE = 10;  // seconds

struct Conn {
    std::string in, out;
    time_t last_seen = 0, last_ping = 0;
    bool closing = false;  // close once `out` is flushed
    bool ws = false;
    std::string room;      // Room id from the WebSocket path
    int member = 0;        // 0 until JOIN
    std::string message;   // a fragmented message being reassembled
    bool fragmented = false;
};

static std::map<int, Conn> conns;    // by fd
static std::map<int, int> member_fd;  // member id -> fd
static std::map<std::string, Room> rooms;
static std::map<std::string, std::pair<std::string, std::string>> files;  // url path -> (content type, body)
static int next_member = 1;  // never reused, so a newcomer can't UNDO a departed Member's Shapes

static std::string lower(std::string s) {
    for (char& c : s) c = (char)tolower((unsigned char)c);
    return s;
}

static const char* content_type(const std::string& path) {
    static const std::map<std::string, const char*> types = {
        {".html", "text/html; charset=utf-8"}, {".js", "text/javascript"}, {".css", "text/css"},
        {".svg", "image/svg+xml"}, {".png", "image/png"}, {".jpg", "image/jpeg"}, {".webp", "image/webp"},
        {".woff2", "font/woff2"}, {".ico", "image/x-icon"}, {".json", "application/json"},
        {".txt", "text/plain; charset=utf-8"}};
    size_t dot = path.rfind('.');
    auto it = dot == std::string::npos ? types.end() : types.find(path.substr(dot));
    return it == types.end() ? "application/octet-stream" : it->second;
}

// Read once at startup: a request can only ever get a file from this map, so there is no path traversal.
static void load_web(const std::string& dir) {
    namespace fs = std::filesystem;
    std::error_code ec;
    for (fs::recursive_directory_iterator it(dir, ec), end; !ec && it != end; it.increment(ec)) {
        if (!it->is_regular_file()) continue;
        std::ifstream f(it->path(), std::ios::binary);
        std::string url = "/" + fs::relative(it->path(), dir).generic_string();
        files[url] = {content_type(url), std::string(std::istreambuf_iterator<char>(f), {})};
    }
    if (files.empty()) printf("no web UI found in %s; serving the WebSocket API only\n", dir.c_str());
}

static void http_reply(Conn& c, const std::string& status, const std::string& type, const std::string& body,
                       const std::string& extra = "") {
    c.out += "HTTP/1.1 " + status + "\r\nContent-Type: " + type + "\r\nContent-Length: " +
             std::to_string(body.size()) +
             "\r\nCache-Control: no-cache\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n" + extra +
             "\r\n" + body;
    c.closing = true;
}

static void ws_send(Conn& c, const std::string& text) { c.out += ws::frame(ws::TEXT, text); }

static void ws_close(Conn& c, int code) {
    c.out += ws::frame(ws::CLOSE, std::string{(char)(code >> 8), (char)(code & 0xFF)});
    c.closing = true;
}

static void deliver(const std::vector<Outgoing>& out) {
    for (auto& o : out) {
        auto it = member_fd.find(o.member);
        if (it != member_fd.end()) ws_send(conns[it->second], o.text);
    }
}

static void upgrade(Conn& c, const std::string& room, std::map<std::string, std::string>& h) {
    if (!valid_room_id(room)) return http_reply(c, "404 Not Found", "text/plain", "no such room\n");
    if (lower(h["upgrade"]) != "websocket" || h["sec-websocket-key"].size() != 24)
        return http_reply(c, "400 Bad Request", "text/plain", "expected a WebSocket upgrade\n");
    if (h["sec-websocket-version"] != "13")
        return http_reply(c, "426 Upgrade Required", "text/plain", "", "Sec-WebSocket-Version: 13\r\n");
    // Browsers always send Origin. Refusing other sites' pages stops them from using a visitor's browser
    // to join Rooms here. shortcut: assumes plain http; behind an HTTPS proxy this must accept https too.
    if (h.count("origin") && h["origin"] != "http://" + h["host"])
        return http_reply(c, "403 Forbidden", "text/plain", "cross-origin WebSocket refused\n");
    c.out += "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
             "Sec-WebSocket-Accept: " + ws::accept_key(h["sec-websocket-key"]) + "\r\n\r\n";
    c.ws = true;
    c.room = room;
}

static void on_http(Conn& c) {
    size_t end = c.in.find("\r\n\r\n");
    if (end == std::string::npos) {
        if (c.in.size() > MAX_REQUEST) http_reply(c, "431 Request Header Fields Too Large", "text/plain", "");
        return;
    }
    std::istringstream req(c.in.substr(0, end));
    c.in.erase(0, end + 4);
    std::string method, target, line;
    req >> method >> target;
    std::getline(req, line);  // rest of the request line
    std::map<std::string, std::string> h;  // lower-case header name -> trimmed value
    while (std::getline(req, line)) {
        size_t colon = line.find(':');
        if (colon == std::string::npos) continue;
        size_t from = line.find_first_not_of(" \t", colon + 1), to = line.find_last_not_of(" \t\r");
        h[lower(line.substr(0, colon))] = from == std::string::npos || to < from ? "" : line.substr(from, to - from + 1);
    }

    if (method != "GET") return http_reply(c, "405 Method Not Allowed", "text/plain", "");
    std::string path = target.substr(0, target.find('?'));
    if (path.compare(0, 4, "/ws/") == 0) return upgrade(c, path.substr(4), h);
    if (path == "/rooms") {
        std::string body;
        for (auto& r : rooms) body += "ROOM " + r.first + " " + std::to_string(r.second.size()) + "\n";
        return http_reply(c, "200 OK", "text/plain; charset=utf-8", body);
    }
    auto it = files.find(path == "/" ? "/index.html" : path);
    if (it == files.end() && path.find('.', path.rfind('/')) == std::string::npos) it = files.find("/index.html");
    if (it == files.end())
        return http_reply(c, "404 Not Found", "text/plain", files.empty() ? "web UI not built\n" : "not found\n");
    http_reply(c, "200 OK", it->second.first, it->second.second);
}

static void on_message(int fd, Conn& c, const std::string& msg) {
    std::vector<Outgoing> out;
    std::istringstream lines(msg);
    for (std::string line; std::getline(lines, line);) {
        if (c.member) {
            rooms.at(c.room).handle(c.member, line, out);
            continue;
        }
        unsigned long long last_id;
        std::string name;
        if (!parse_join(line, last_id, name)) return ws_close(c, 1008);  // first line must be a valid JOIN
        auto it = rooms.find(c.room);
        if (it == rooms.end()) {
            if (rooms.size() >= MAX_ROOMS) return ws_send(c, "FULL server"), ws_close(c, 1000);
            it = rooms.emplace(c.room, Room((unsigned long long)time(nullptr) * 1000)).first;
        }
        if (it->second.full()) return ws_send(c, "FULL room"), ws_close(c, 1000);
        c.member = next_member++;
        member_fd[c.member] = fd;
        it->second.join(c.member, name, last_id, out);
        printf("room %s: %s joined as member %d (%zu here)\n", c.room.c_str(), name.c_str(), c.member,
               it->second.size());
    }
    deliver(out);
}

static void on_ws(int fd, Conn& c) {
    while (!c.closing) {
        ws::Frame f;
        size_t used;
        int code;
        ws::Parse r = ws::parse_frame(c.in, MAX_MESSAGE, f, used, code);
        if (r == ws::Parse::INCOMPLETE) return;
        if (r == ws::Parse::ERROR) return ws_close(c, code);
        c.in.erase(0, used);
        switch (f.opcode) {
            case ws::PING: c.out += ws::frame(ws::PONG, f.payload); break;
            case ws::PONG: break;
            case ws::CLOSE: return ws_close(c, 1000);
            case ws::BINARY: return ws_close(c, 1003);
            default:  // TEXT starts a message, CONTINUATION extends one
                if ((f.opcode == ws::TEXT) == c.fragmented) return ws_close(c, 1002);
                c.message += f.payload;
                if (c.message.size() > MAX_MESSAGE) return ws_close(c, 1009);
                c.fragmented = !f.fin;
                if (f.fin) {
                    std::string msg;
                    msg.swap(c.message);
                    if (!ws::valid_utf8(msg)) return ws_close(c, 1007);
                    on_message(fd, c, msg);
                }
        }
    }
}

static bool flush(int fd, Conn& c) {  // false if the socket is dead
    while (!c.out.empty()) {
        ssize_t n = send(fd, c.out.data(), c.out.size(), MSG_NOSIGNAL);
        if (n > 0) {
            c.out.erase(0, n);
        } else if (n < 0 && errno != EINTR) {
            return errno == EAGAIN || errno == EWOULDBLOCK;
        }
    }
    return true;
}

static void drop(int fd) {
    Conn& c = conns[fd];
    if (c.member) {
        std::vector<Outgoing> out;
        Room& room = rooms.at(c.room);
        room.leave(c.member, out);
        member_fd.erase(c.member);
        deliver(out);
        printf("room %s: member %d left (%zu here)\n", c.room.c_str(), c.member, room.size());
    }
    flush(fd, c);  // best effort, e.g. a close frame
    close(fd);
    conns.erase(fd);
}

int main(int argc, char** argv) {
    int port = argc > 1 ? atoi(argv[1]) : 8080;
    if (port <= 0 || port > 65535) {
        fprintf(stderr, "usage: %s [port] [web_dir]\n", argv[0]);
        return 1;
    }
    setvbuf(stdout, nullptr, _IOLBF, 0);
    signal(SIGPIPE, SIG_IGN);
    load_web(argc > 2 ? argv[2] : "web");

    int lfd = socket(AF_INET, SOCK_STREAM, 0);
    int yes = 1;
    setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof yes);
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = INADDR_ANY;
    addr.sin_port = htons(port);
    if (lfd < 0 || bind(lfd, (sockaddr*)&addr, sizeof addr) < 0 || listen(lfd, 64) < 0) {
        perror("listen");
        return 1;
    }
    fcntl(lfd, F_SETFL, O_NONBLOCK);
    printf("Inkbubble listening on http://localhost:%d\n", port);

    for (;;) {
        std::vector<pollfd> pfds{{lfd, POLLIN, 0}};
        for (auto& [fd, c] : conns) pfds.push_back({fd, (short)(POLLIN | (c.out.empty() ? 0 : POLLOUT)), 0});
        if (poll(pfds.data(), pfds.size(), 1000) < 0 && errno != EINTR) {
            perror("poll");
            return 1;
        }
        time_t now = time(nullptr);

        if (pfds[0].revents & POLLIN) {
            for (int fd; (fd = accept(lfd, nullptr, nullptr)) >= 0;) {
                if (conns.size() >= MAX_CONNS) {
                    close(fd);
                    continue;
                }
                fcntl(fd, F_SETFL, O_NONBLOCK);
                setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &yes, sizeof yes);  // small messages, sent right away
                conns[fd].last_seen = now;
            }
        }

        std::set<int> dead;
        for (size_t i = 1; i < pfds.size(); i++) {
            int fd = pfds[i].fd;
            if (!(pfds[i].revents & (POLLIN | POLLHUP | POLLERR))) continue;
            Conn& c = conns[fd];
            char buf[16384];
            while (!c.closing) {  // after a close we ignore whatever else arrives
                ssize_t n = recv(fd, buf, sizeof buf, 0);
                if (n < 0 && errno == EINTR) continue;
                if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) break;
                if (n <= 0) {
                    dead.insert(fd);
                    break;
                }
                c.in.append(buf, n);
                c.last_seen = now;
                if (!c.ws) on_http(c);
                if (c.ws) on_ws(fd, c);  // also right after the upgrade, for bytes that came with it
            }
        }

        for (auto& [fd, c] : conns) {
            if (dead.count(fd)) continue;
            if (!flush(fd, c) || c.out.size() > MAX_BACKLOG || (c.closing && c.out.empty()) ||
                now - c.last_seen > (c.ws ? WS_IDLE : HTTP_IDLE)) {
                dead.insert(fd);
            } else if (c.ws && now - c.last_seen >= PING_EVERY && now - c.last_ping >= PING_EVERY) {
                c.out += ws::frame(ws::PING, "");  // the browser's automatic pong refreshes last_seen
                c.last_ping = now;
            }
        }
        for (int fd : dead) drop(fd);

        for (auto it = rooms.begin(); it != rooms.end();) {
            if (it->second.size() == 0 && now - it->second.empty_since > ROOM_TTL) {
                printf("room %s: closed after %d s empty\n", it->first.c_str(), ROOM_TTL);
                it = rooms.erase(it);
            } else {
                ++it;
            }
        }
    }
}
