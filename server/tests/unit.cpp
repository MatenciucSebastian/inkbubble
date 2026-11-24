// Unit tests for the WebSocket layer and the Room protocol. Run: make test (built with ASan + UBSan).
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

#include "../src/room.hpp"
#include "../src/ws.hpp"

static int failures = 0;
#define CHECK(cond)                                                          \
    do {                                                                     \
        if (!(cond)) {                                                       \
            std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);      \
            failures++;                                                      \
        }                                                                    \
    } while (0)

static std::string hex(const std::string& s) {
    static const char* d = "0123456789abcdef";
    std::string out;
    for (unsigned char c : s) out += {d[c >> 4], d[c & 15]};
    return out;
}

// A masked client frame, the way a browser sends it.
static std::string client_frame(int first_byte, const std::string& payload, const std::string& mask = "abcd") {
    std::string f(1, (char)first_byte);
    unsigned long long n = payload.size();
    if (n < 126) {
        f += (char)(0x80 | n);
    } else if (n <= 0xFFFF) {
        f += {(char)(0x80 | 126), (char)(n >> 8), (char)n};
    } else {
        f += (char)(0x80 | 127);
        for (int i = 7; i >= 0; i--) f += (char)(n >> (8 * i));
    }
    f += mask;
    for (size_t i = 0; i < n; i++) f += (char)(payload[i] ^ mask[i % 4]);
    return f;
}

static void test_handshake() {
    CHECK(hex(ws::sha1("")) == "da39a3ee5e6b4b0d3255bfef95601890afd80709");
    CHECK(hex(ws::sha1("abc")) == "a9993e364706816aba3e25717850c26c9cd0d89d");
    CHECK(hex(ws::sha1("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")) ==
          "84983e441c3bd26ebaae4aa1f95129e5e54670f1");  // spans two blocks
    CHECK(hex(ws::sha1(std::string(1000000, 'a'))) == "34aa973cd4c4daa4f61eeb2bdbad27316534016f");
    CHECK(ws::base64("") == "");
    CHECK(ws::base64("f") == "Zg==");
    CHECK(ws::base64("fo") == "Zm8=");
    CHECK(ws::base64("foo") == "Zm9v");
    CHECK(ws::base64("foobar") == "Zm9vYmFy");
    CHECK(ws::accept_key("dGhlIHNhbXBsZSBub25jZQ==") == "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");  // RFC 6455 section 1.3
}

static void test_frames() {
    ws::Frame f;
    size_t used = 0;
    int code = 0;
    auto parse = [&](const std::string& buf, size_t max = 100000) { return ws::parse_frame(buf, max, f, used, code); };

    std::string hello("\x81\x85\x37\xfa\x21\x3d\x7f\x9f\x4d\x51\x58", 11);  // RFC 6455 section 5.7
    CHECK(parse(hello) == ws::Parse::OK);
    CHECK(f.fin && f.opcode == ws::TEXT && f.payload == "Hello" && used == 11);
    for (size_t n = 0; n < hello.size(); n++) CHECK(parse(hello.substr(0, n)) == ws::Parse::INCOMPLETE);
    CHECK(parse(hello + client_frame(0x89, "p")) == ws::Parse::OK && used == 11);  // stops at the first frame

    std::string mid(300, 'x'), big(70000, 'y');
    CHECK(parse(client_frame(0x81, mid)) == ws::Parse::OK && f.payload == mid);  // 16-bit length
    CHECK(parse(client_frame(0x81, big)) == ws::Parse::OK && f.payload == big);  // 64-bit length
    CHECK(parse(client_frame(0x01, "a")) == ws::Parse::OK && !f.fin);            // first fragment
    CHECK(parse(client_frame(0x81, mid).substr(0, 4), 100) == ws::Parse::ERROR && code == 1009);  // from the header alone

    CHECK(parse(ws::frame(ws::TEXT, "hi")) == ws::Parse::ERROR && code == 1002);  // unmasked
    CHECK(parse(client_frame(0xC1, "hi")) == ws::Parse::ERROR && code == 1002);   // RSV1 set
    CHECK(parse(client_frame(0x83, "hi")) == ws::Parse::ERROR);                   // reserved opcode
    CHECK(parse(client_frame(0x89, std::string(126, 'p'))) == ws::Parse::ERROR);  // control frame too long
    CHECK(parse(client_frame(0x09, "p")) == ws::Parse::ERROR);                    // fragmented control frame

    CHECK(ws::frame(ws::TEXT, "Hi") == std::string("\x81\x02Hi", 4));
    CHECK(ws::frame(ws::TEXT, mid).substr(0, 4) == std::string("\x81\x7e\x01\x2c", 4));
    CHECK(ws::frame(ws::TEXT, big).size() == big.size() + 10);

    std::srand(1);  // random bytes never crash the parser (the sanitizers would catch a bad read)
    for (int i = 0; i < 200000; i++) {
        std::string junk(std::rand() % 24, '\0');
        for (char& c : junk) c = (char)std::rand();
        if (i % 2) junk[1] |= (char)0x80;  // half of them masked, to get past the first check
        parse(junk, 64);
    }

    CHECK(ws::valid_utf8("plain ascii"));
    CHECK(ws::valid_utf8("\xc3\xa9 \xe2\x9c\xb6 \xf0\x9f\x96\x8b"));  // é ✶ 🖋
    CHECK(!ws::valid_utf8("\xc3"));              // truncated
    CHECK(!ws::valid_utf8("\xc0\xaf"));          // overlong
    CHECK(!ws::valid_utf8("\xed\xa0\x80"));      // surrogate
    CHECK(!ws::valid_utf8("\xf4\x90\x80\x80"));  // past U+10FFFF
    CHECK(!ws::valid_utf8("\xff"));
}

// Everything a member received, one message per line.
static std::string got(const std::vector<Outgoing>& out, int member) {
    std::string s;
    for (auto& o : out)
        if (o.member == member) s += o.text + "\n";
    return s;
}

static bool has(const std::string& s, const std::string& part) { return s.find(part) != std::string::npos; }

static void test_room() {
    Room room(1000);
    std::vector<Outgoing> out;
    room.join(1, "Ana", 0, out);
    CHECK(got(out, 1) == "WELCOME 1\nMEMBER 1 Ana\nCLEAR 1000\n\n");
    out.clear();
    room.join(2, "Bo Li", 0, out);
    CHECK(got(out, 1) == "MEMBER 2 Bo Li\n");
    CHECK(has(got(out, 2), "MEMBER 1 Ana\nMEMBER 2 Bo Li\n"));

    out.clear();
    room.handle(1, "DRAW rectangle #112233 dots:#FF0000 10 20 -30 40", out);
    CHECK(got(out, 1) == "SHAPE 1001 rectangle #112233 dots:#FF0000 10 20 -30 40\n");
    CHECK(got(out, 2) == got(out, 1));  // the sender too: every Member draws it from the server's copy
    out.clear();
    room.handle(2, "DRAW pen #000000 -   1 1 2 2 0003 3", out);
    CHECK(got(out, 1) == "SHAPE 1002 pen #000000 - 1 1 2 2 3 3\n");  // rebuilt from the parsed values

    std::string long_pen = "DRAW pen #000000 -";
    for (int i = 0; i < 2001; i++) long_pen += " 1 1";
    const std::string bad[] = {
        "DRAW triangle #000000 - 0 0 1 1",          "DRAW line #00000 - 0 0 1 1",
        "DRAW line #00000g - 0 0 1 1",              "DRAW line #000000 solid:#ffffff 0 0 1 1",
        "DRAW pen #000000 dots:#ffffff 0 0 1 1",    "DRAW rectangle #000000 stripes:#ffffff 0 0 1 1",
        "DRAW rectangle #000000 solid: 0 0 1 1",    "DRAW rectangle #000000 - 0 0 1 1 2 2",
        "DRAW rectangle #000000 - 0 0 1",           "DRAW rectangle #000000 - 0 0 1 10001",
        "DRAW rectangle #000000 - 0 0 1 1x",        "DRAW rectangle #000000 - 0 0 1 +1",
        "DRAW pen #000000 - 0 0",                   long_pen,
        "UNDO now",                                 "CLEAR all",
        "JOIN 0 Ana",                               "",
    };
    out.clear();
    for (auto& line : bad) room.handle(1, line, out);
    CHECK(out.empty());

    room.handle(1, "UNDO", out);
    CHECK(got(out, 2) == "REMOVE 1003 1001\n");
    out.clear();
    room.handle(1, "UNDO", out);  // Ana has nothing left, and Bo's pen is not hers
    CHECK(out.empty());

    room.leave(2, out);
    CHECK(got(out, 1) == "LEFT 2\n");
    out.clear();
    room.join(3, "Bo Li", 1002, out);  // reconnecting after seeing up to 1002: only what was missed
    CHECK(has(got(out, 3), "\nREMOVE 1003 1001\n") && !has(got(out, 3), "CLEAR") && !has(got(out, 3), "SHAPE"));
    out.clear();
    room.join(4, "Cy", 5, out);  // from before the last CLEAR: start over
    CHECK(has(got(out, 4), "CLEAR 1000\nSHAPE 1001"));
    out.clear();
    room.join(5, "Di", 99999, out);  // never issued (e.g. an old server's ids): start over
    CHECK(has(got(out, 5), "CLEAR 1000\n"));

    out.clear();
    room.handle(3, "CLEAR", out, 5000);
    CHECK(got(out, 1) == "CLEAR 1004 3\n");  // says who cleared

    out.clear();  // RESTORE within 10 s brings back the live Shape (Bo's pen; Ana's rectangle was undone) with a new id
    room.handle(4, "RESTORE", out, 5010);
    CHECK(got(out, 1) == "RESTORED 4\nSHAPE 1005 pen #000000 - 1 1 2 2 3 3\n");
    out.clear();
    room.handle(4, "RESTORE", out, 5010);  // only once
    CHECK(out.empty());
    room.handle(3, "UNDO", out);  // Bo is member 3 now, so the restored pen isn't his to undo (it was member 2's)
    CHECK(out.empty());
    room.handle(3, "CLEAR", out, 6000);
    out.clear();
    room.handle(3, "RESTORE", out, 6011);  // too late
    CHECK(out.empty());
    out.clear();
    room.handle(3, "DRAW line #000000 - 0 0 1 1", out);  // ids carry on after the restore and the second CLEAR
    room.handle(3, "CLEAR", out, 7000);
    out.clear();
    room.handle(1, "RESTORE", out, 7001);
    room.handle(3, "UNDO", out);  // the drawer of a restored Shape can still undo it
    CHECK(has(got(out, 1), "RESTORED 1\nSHAPE ") && has(got(out, 1), "\nREMOVE "));
    out.clear();
    room.handle(3, "CLEAR", out);
    out.clear();
    room.join(6, "Ed", 0, out);
    CHECK(has(got(out, 6), "CLEAR 1011\n") && !has(got(out, 6), "SHAPE"));  // a joiner's reset names nobody

    std::string stroke = "DRAW pen #000000 -";  // fill the Board, then it refuses more until a CLEAR
    for (int i = 0; i < 2000; i++) stroke += " -9999 -9999";
    out.clear();
    for (size_t i = 0; i < Room::MAX_BOARD_BYTES / 20000 + 1; i++) room.handle(1, stroke, out);
    CHECK(got(out, 1).find("FULL board") != std::string::npos && got(out, 6).find("FULL board") == std::string::npos);
    out.clear();
    room.handle(1, "CLEAR", out);
    room.handle(1, "DRAW line #000000 - 0 0 1 1", out);
    CHECK(has(got(out, 1), "SHAPE"));

    out.clear();  // SIGNAL goes to exactly one other Member of the Room, marked with the sender
    room.handle(1, "SIGNAL 3 {\"type\":\"offer\",\"sdp\":\"v=0 a b\"}", out);
    CHECK(out.size() == 1 && out[0].member == 3 && out[0].text == "SIGNAL 1 {\"type\":\"offer\",\"sdp\":\"v=0 a b\"}");
    out.clear();
    for (auto line : {"SIGNAL 1 x", "SIGNAL 42 x", "SIGNAL 3", "SIGNAL 3 ", "SIGNAL x x", "SIGNAL  3 x", "CHAT 1 x",
                      "CHAT 42 x", "CHAT 3", "CHAT 3 ", "CHAT  3 x", "CHATTY 3 x"})
        room.handle(1, line, out);  // to yourself, to a stranger, no payload, bad id, extra space, unknown command
    CHECK(out.empty());
    room.handle(1, "CHAT 3 hi  there", out);  // a relayed Message keeps its text exactly, spaces included
    CHECK(out.size() == 1 && out[0].member == 3 && out[0].text == "CHAT 1 hi  there");

    Room small(0);
    for (int m = 1; m <= 8; m++) {
        CHECK(!small.full());
        small.join(m, "m", 0, out);
    }
    CHECK(small.full());
}

static void test_names() {
    unsigned long long id;
    std::string name;
    CHECK(parse_join("JOIN 0 Ana", id, name) && id == 0 && name == "Ana");
    CHECK(parse_join("JOIN 42 Bo Li", id, name) && id == 42 && name == "Bo Li");
    CHECK(parse_join("JOIN 0 " + std::string(24, 'a'), id, name));
    CHECK(!parse_join("JOIN 0 " + std::string(25, 'a'), id, name));
    std::string e24;
    for (int i = 0; i < 24; i++) e24 += "\xc3\xa9";  // 24 characters, 48 bytes
    CHECK(parse_join("JOIN 0 " + e24, id, name));
    CHECK(!parse_join("JOIN 0 ", id, name));
    CHECK(!parse_join("JOIN 0    ", id, name));
    CHECK(!parse_join("JOIN 0 a\tb", id, name));
    CHECK(!parse_join("JOIN x Ana", id, name));
    CHECK(!parse_join("JOIN -1 Ana", id, name));
    CHECK(!parse_join("join 0 Ana", id, name));

    CHECK(valid_room_id("k7m2qx"));
    CHECK(!valid_room_id(""));
    CHECK(!valid_room_id("K7M2QX"));
    CHECK(!valid_room_id("../etc"));
    CHECK(!valid_room_id(std::string(17, 'a')));
}

int main() {
    test_handshake();
    test_frames();
    test_room();
    test_names();
    std::printf(failures ? "%d check(s) failed\n" : "all unit tests passed\n", failures);
    return failures ? 1 : 0;
}
