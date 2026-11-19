// WebSocket (RFC 6455) building blocks: the handshake key, frame parsing and framing, UTF-8 checks.
// Pure functions with no sockets, so tests/unit.cpp can drive them directly.
#pragma once
#include <cstddef>
#include <string>

namespace ws {

std::string sha1(const std::string& data);  // 20 raw bytes
std::string base64(const std::string& data);
std::string accept_key(const std::string& client_key);  // Sec-WebSocket-Accept for a Sec-WebSocket-Key

enum Opcode { CONTINUATION = 0x0, TEXT = 0x1, BINARY = 0x2, CLOSE = 0x8, PING = 0x9, PONG = 0xA };

struct Frame {
    bool fin = false;
    int opcode = 0;
    std::string payload;  // already unmasked
};

enum class Parse { INCOMPLETE, OK, ERROR };

// Parses one client frame from the front of `buf`. OK sets `used` to the bytes it took.
// ERROR sets `close_code`: 1002 (protocol error) or 1009 (payload over `max_payload`, caught from the header alone).
Parse parse_frame(const std::string& buf, size_t max_payload, Frame& out, size_t& used, int& close_code);

// One unmasked server frame with FIN set.
std::string frame(int opcode, const std::string& payload);

bool valid_utf8(const std::string& s);

}  // namespace ws
