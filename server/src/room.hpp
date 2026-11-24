// A Room: its Members and its Board. Knows nothing about sockets: every reply is an Outgoing
// (member id, message) that the caller delivers.
//
// Protocol (text, one command per line; a WebSocket message may hold several lines):
//   client -> server   JOIN <last_id> <display name>     first line on a new connection
//                      DRAW <type> <outline> <fill> <x1> <y1> <x2> <y2> [<x> <y> ...]
//                      UNDO                              remove your own latest Shape
//                      CLEAR
//                      RESTORE                           bring back what the last CLEAR removed (within 10 s)
//                      SIGNAL <member_id> <payload>      WebRTC setup for a Direct link, relayed to that Member
//                      CHAT <member_id> <text>           a Message for a Member with no Direct link, relayed
//   server -> client   WELCOME <member_id>
//                      MEMBER <member_id> <display name>  someone present (or arriving)
//                      LEFT <member_id>
//                      SHAPE <id> <type> <outline> <fill> <x1> <y1> ...
//                      REMOVE <id> <shape_id>
//                      CLEAR <id> [<member_id>]          who cleared; absent when a reconnect is reset
//                      RESTORED <member_id>              followed by the brought-back Shapes, with new ids
//                      SIGNAL <from_member_id> <payload>
//                      CHAT <from_member_id> <text>
//                      FULL room | FULL server | FULL board
// type: line | rectangle | circle | ellipse | pen. Colors are #rrggbb. fill is "-" (none) or
// solid|dots|hatch:#rrggbb; lines and pens have none. circle = center + a point on the edge,
// pen = 2..2000 points, the others = two corners or ends.
// SIGNAL and CHAT payloads are opaque to the server. Messages go over Direct links; CHAT carries them only
// between Members whose browsers couldn't make one (the browser cleans the text on arrival).
// Every Board event gets the next id. JOIN's last_id ("everything after this") lets a reconnecting
// client get only what it missed; an id from before the last CLEAR, or one never issued, resets it.
#pragma once
#include <cstddef>
#include <ctime>
#include <map>
#include <string>
#include <vector>

struct Outgoing {
    int member;
    std::string text;
};

class Room {
public:
    static constexpr size_t MAX_MEMBERS = 8;
    static constexpr size_t MAX_BOARD_BYTES = 8 << 20;  // bounds memory; past it, Members must CLEAR
    static constexpr int RESTORE_SECONDS = 10;          // how long a CLEAR can be taken back

    explicit Room(unsigned long long clear_id) : clear_id_(clear_id) {}

    size_t size() const { return members_.size(); }
    bool full() const { return members_.size() >= MAX_MEMBERS; }
    // Adds a Member; they get everyone present plus the Board events after `last_id`.
    void join(int member, const std::string& name, unsigned long long last_id, std::vector<Outgoing>& out);
    void leave(int member, std::vector<Outgoing>& out);
    // One line from a Member (DRAW, UNDO, CLEAR, RESTORE, SIGNAL or CHAT). Anything invalid is ignored.
    void handle(int member, const std::string& line, std::vector<Outgoing>& out, time_t now = time(nullptr));

    time_t empty_since = 0;

private:
    struct Event {
        std::string line;
        int author;  // 0 for REMOVE events, so UNDO never picks them
        bool removed;
    };
    std::map<int, std::string> members_;  // member id -> display name
    std::vector<Event> events_;           // since the last CLEAR; events_[i] has id clear_id_ + 1 + i
    unsigned long long clear_id_;
    size_t bytes_ = 0;
    std::vector<Event> cleared_;  // the live Shapes the last CLEAR removed, until RESTORE or restore_until_
    time_t restore_until_ = 0;

    unsigned long long next_id() const { return clear_id_ + events_.size() + 1; }
    void broadcast(const std::string& text, std::vector<Outgoing>& out) const;
    void add_event(const std::string& line, int author, std::vector<Outgoing>& out);
};

// "JOIN <last_id> <name>": 1..24 characters, not blank, no control characters. Expects valid UTF-8.
bool parse_join(const std::string& line, unsigned long long& last_id, std::string& name);
bool valid_room_id(const std::string& id);  // 1..16 of [a-z0-9]
