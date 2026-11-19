#include "ws.hpp"

#include <cstdint>

namespace ws {

static uint32_t rol(uint32_t x, int n) { return (x << n) | (x >> (32 - n)); }

std::string sha1(const std::string& data) {
    uint32_t h[5] = {0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0};
    std::string msg = data;
    uint64_t bits = (uint64_t)data.size() * 8;
    msg += (char)0x80;
    while (msg.size() % 64 != 56) msg += (char)0;
    for (int i = 7; i >= 0; i--) msg += (char)(bits >> (i * 8));

    for (size_t off = 0; off < msg.size(); off += 64) {
        uint32_t w[80];
        for (int i = 0; i < 16; i++) {
            const unsigned char* p = (const unsigned char*)&msg[off + 4 * i];
            w[i] = (uint32_t)p[0] << 24 | (uint32_t)p[1] << 16 | (uint32_t)p[2] << 8 | p[3];
        }
        for (int i = 16; i < 80; i++) w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
        for (int i = 0; i < 80; i++) {
            uint32_t f, k;
            if (i < 20) f = (b & c) | (~b & d), k = 0x5A827999;
            else if (i < 40) f = b ^ c ^ d, k = 0x6ED9EBA1;
            else if (i < 60) f = (b & c) | (b & d) | (c & d), k = 0x8F1BBCDC;
            else f = b ^ c ^ d, k = 0xCA62C1D6;
            uint32_t t = rol(a, 5) + f + e + k + w[i];
            e = d, d = c, c = rol(b, 30), b = a, a = t;
        }
        h[0] += a, h[1] += b, h[2] += c, h[3] += d, h[4] += e;
    }
    std::string out;
    for (uint32_t v : h)
        for (int i = 3; i >= 0; i--) out += (char)(v >> (i * 8));
    return out;
}

std::string base64(const std::string& in) {
    static const char* T = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const unsigned char* p = (const unsigned char*)in.data();
    std::string out;
    size_t i = 0;
    for (; i + 2 < in.size(); i += 3) {
        uint32_t v = (uint32_t)p[i] << 16 | (uint32_t)p[i + 1] << 8 | p[i + 2];
        out += {T[v >> 18 & 63], T[v >> 12 & 63], T[v >> 6 & 63], T[v & 63]};
    }
    if (size_t rest = in.size() - i) {
        uint32_t v = (uint32_t)p[i] << 16 | (rest == 2 ? (uint32_t)p[i + 1] << 8 : 0);
        out += {T[v >> 18 & 63], T[v >> 12 & 63], rest == 2 ? T[v >> 6 & 63] : '=', '='};
    }
    return out;
}

std::string accept_key(const std::string& client_key) {
    return base64(sha1(client_key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"));
}

Parse parse_frame(const std::string& buf, size_t max_payload, Frame& out, size_t& used, int& close_code) {
    if (buf.size() < 2) return Parse::INCOMPLETE;
    const unsigned char* p = (const unsigned char*)buf.data();
    bool fin = p[0] & 0x80;
    int opcode = p[0] & 0x0F;
    close_code = 1002;
    if (p[0] & 0x70) return Parse::ERROR;  // RSV bits: no extensions were negotiated
    if (!(p[1] & 0x80)) return Parse::ERROR;  // every client frame must be masked
    if (opcode != CONTINUATION && opcode != TEXT && opcode != BINARY && opcode != CLOSE && opcode != PING &&
        opcode != PONG)
        return Parse::ERROR;

    uint64_t len = p[1] & 0x7F;
    size_t pos = 2;
    if (len == 126) {
        if (buf.size() < 4) return Parse::INCOMPLETE;
        len = (uint64_t)p[2] << 8 | p[3];
        pos = 4;
    } else if (len == 127) {
        if (buf.size() < 10) return Parse::INCOMPLETE;
        len = 0;
        for (int i = 2; i < 10; i++) len = len << 8 | p[i];
        pos = 10;
    }
    if ((opcode & 0x8) && (len > 125 || !fin)) return Parse::ERROR;  // control frames are short and unfragmented
    if (len > max_payload) {
        close_code = 1009;
        return Parse::ERROR;
    }
    if (buf.size() < pos + 4 + len) return Parse::INCOMPLETE;

    const unsigned char* mask = p + pos;
    pos += 4;
    out.fin = fin;
    out.opcode = opcode;
    out.payload.assign(buf, pos, len);
    for (size_t i = 0; i < len; i++) out.payload[i] ^= mask[i % 4];
    used = pos + len;
    return Parse::OK;
}

std::string frame(int opcode, const std::string& payload) {
    std::string f(1, (char)(0x80 | opcode));
    uint64_t n = payload.size();
    if (n < 126) {
        f += (char)n;
    } else if (n <= 0xFFFF) {
        f += {(char)126, (char)(n >> 8), (char)n};
    } else {
        f += (char)127;
        for (int i = 7; i >= 0; i--) f += (char)(n >> (i * 8));
    }
    return f + payload;
}

bool valid_utf8(const std::string& s) {
    const unsigned char* p = (const unsigned char*)s.data();
    size_t i = 0, n = s.size();
    while (i < n) {
        unsigned char c = p[i];
        if (c < 0x80) {
            i++;
            continue;
        }
        size_t len;
        uint32_t cp;
        if ((c & 0xE0) == 0xC0) len = 2, cp = c & 0x1F;
        else if ((c & 0xF0) == 0xE0) len = 3, cp = c & 0x0F;
        else if ((c & 0xF8) == 0xF0) len = 4, cp = c & 0x07;
        else return false;
        if (i + len > n) return false;
        for (size_t k = 1; k < len; k++) {
            if ((p[i + k] & 0xC0) != 0x80) return false;
            cp = cp << 6 | (p[i + k] & 0x3F);
        }
        bool overlong = (len == 2 && cp < 0x80) || (len == 3 && cp < 0x800) || (len == 4 && cp < 0x10000);
        if (overlong || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) return false;
        i += len;
    }
    return true;
}

}  // namespace ws
