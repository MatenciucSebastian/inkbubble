#include "room.hpp"

#include <cctype>
#include <charconv>
#include <set>
#include <sstream>

static const int MAX_COORD = 10000;
static const size_t MAX_PEN_POINTS = 2000;
static const size_t MAX_NAME = 24;
static const std::set<std::string> TYPES = {"line", "rectangle", "circle", "ellipse", "pen"};
static const std::set<std::string> FILLS = {"solid", "dots", "hatch"};

template <typename T>
static bool parse_number(const std::string& s, T& v) {
    auto r = std::from_chars(s.data(), s.data() + s.size(), v);
    return r.ec == std::errc() && r.ptr == s.data() + s.size();
}

static bool valid_color(const std::string& c) {
    if (c.size() != 7 || c[0] != '#') return false;
    for (size_t i = 1; i < 7; i++)
        if (!isxdigit((unsigned char)c[i])) return false;
    return true;
}

static bool valid_fill(const std::string& f) {
    size_t colon = f.find(':');
    return f == "-" || (colon != std::string::npos && FILLS.count(f.substr(0, colon)) && valid_color(f.substr(colon + 1)));
}

// The tokens of a DRAW line -> the Shape part of a SHAPE line, rebuilt from the parsed values, or "" if invalid.
static std::string parse_draw(const std::vector<std::string>& t) {
    if (t.size() < 8 || t.size() % 2) return "";
    const std::string &type = t[1], &outline = t[2], &fill = t[3];
    size_t points = (t.size() - 4) / 2;
    bool open = type == "line" || type == "pen";  // nothing inside to fill
    if (!TYPES.count(type) || !valid_color(outline) || !valid_fill(fill) || (open && fill != "-")) return "";
    if (type == "pen" ? points > MAX_PEN_POINTS : points != 2) return "";
    std::string shape = type + " " + outline + " " + fill;
    for (size_t i = 4; i < t.size(); i++) {
        int v;
        if (!parse_number(t[i], v) || v < -MAX_COORD || v > MAX_COORD) return "";
        shape += " " + std::to_string(v);
    }
    return shape;
}

void Room::broadcast(const std::string& text, std::vector<Outgoing>& out) const {
    for (auto& m : members_) out.push_back({m.first, text});
}

void Room::add_event(const std::string& line, int author, std::vector<Outgoing>& out) {
    events_.push_back({line, author, false});
    bytes_ += line.size();
    broadcast(line, out);
}

void Room::join(int member, const std::string& name, unsigned long long last_id, std::vector<Outgoing>& out) {
    broadcast("MEMBER " + std::to_string(member) + " " + name, out);
    members_[member] = name;

    std::string msg = "WELCOME " + std::to_string(member) + "\n";
    for (auto& m : members_) msg += "MEMBER " + std::to_string(m.first) + " " + m.second + "\n";
    size_t from = last_id - clear_id_;
    if (last_id < clear_id_ || last_id >= next_id()) {
        msg += "CLEAR " + std::to_string(clear_id_) + "\n";
        from = 0;
    }
    for (size_t i = from; i < events_.size(); i++) msg += events_[i].line + "\n";
    out.push_back({member, msg});
}

void Room::leave(int member, std::vector<Outgoing>& out) {
    if (!members_.erase(member)) return;
    broadcast("LEFT " + std::to_string(member), out);
    if (members_.empty()) empty_since = time(nullptr);
}

void Room::handle(int member, const std::string& line, std::vector<Outgoing>& out, time_t now) {
    size_t start = line.compare(0, 7, "SIGNAL ") == 0 ? 7 : line.compare(0, 5, "CHAT ") == 0 ? 5 : 0;
    if (start) {  // before tokenizing: the payload is passed on as-is
        size_t space = line.find(' ', start);
        int to;
        if (space == std::string::npos || space + 1 == line.size() ||
            !parse_number(line.substr(start, space - start), to) || to == member || !members_.count(to))
            return;
        out.push_back({to, line.substr(0, start) + std::to_string(member) + line.substr(space)});
        return;
    }

    std::istringstream in(line);
    std::vector<std::string> t;
    for (std::string tok; in >> tok;) t.push_back(tok);
    if (t.empty()) return;

    if (t[0] == "DRAW") {
        std::string shape = parse_draw(t);
        if (shape.empty()) return;
        std::string event = "SHAPE " + std::to_string(next_id()) + " " + shape;
        if (bytes_ + event.size() > MAX_BOARD_BYTES) return out.push_back({member, "FULL board"});
        add_event(event, member, out);
    } else if (t[0] == "UNDO" && t.size() == 1) {
        for (size_t i = events_.size(); i-- > 0;) {
            if (events_[i].author == member && !events_[i].removed) {
                events_[i].removed = true;
                // Not capped: each REMOVE needs a live Shape, so their number is already bounded.
                add_event("REMOVE " + std::to_string(next_id()) + " " + std::to_string(clear_id_ + 1 + i), 0, out);
                return;
            }
        }
    } else if (t[0] == "CLEAR" && t.size() == 1) {
        cleared_.clear();
        for (auto& e : events_)
            if (e.author && !e.removed) cleared_.push_back(e);  // live Shapes only
        restore_until_ = now + RESTORE_SECONDS;
        clear_id_ = next_id();
        events_.clear();
        bytes_ = 0;
        broadcast("CLEAR " + std::to_string(clear_id_) + " " + std::to_string(member), out);
    } else if (t[0] == "RESTORE" && t.size() == 1) {
        if (cleared_.empty() || now > restore_until_) return;
        size_t bytes = 0;
        for (auto& e : cleared_) bytes += e.line.size();
        if (bytes_ + bytes > MAX_BOARD_BYTES) return out.push_back({member, "FULL board"});
        broadcast("RESTORED " + std::to_string(member), out);
        for (auto& e : cleared_)  // re-issued on top of anything drawn since, keeping each author's Undo
            add_event("SHAPE " + std::to_string(next_id()) + e.line.substr(e.line.find(' ', 6)), e.author, out);
        cleared_.clear();
    }
}

bool parse_join(const std::string& line, unsigned long long& last_id, std::string& name) {
    if (line.compare(0, 5, "JOIN ") != 0) return false;
    size_t space = line.find(' ', 5);
    if (space == std::string::npos || !parse_number(line.substr(5, space - 5), last_id)) return false;
    name = line.substr(space + 1);

    size_t chars = 0;
    bool blank = true;
    for (unsigned char c : name) {
        if (c < 0x20 || c == 0x7F) return false;
        if ((c & 0xC0) != 0x80) chars++;  // count code points, not bytes
        if (c != ' ') blank = false;
    }
    return chars >= 1 && chars <= MAX_NAME && !blank;
}

bool valid_room_id(const std::string& id) {
    if (id.empty() || id.size() > 16) return false;
    for (char c : id)
        if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'))) return false;
    return true;
}
