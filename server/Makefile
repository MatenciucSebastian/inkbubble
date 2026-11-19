# Build: make        Unit tests (under ASan + UBSan): make test
CXXFLAGS ?= -std=c++17 -O2 -Wall -Wextra
LIB = src/ws.cpp src/room.cpp
HDR = src/ws.hpp src/room.hpp

inkbubble: src/main.cpp $(LIB) $(HDR)
	$(CXX) $(CXXFLAGS) -o $@ src/main.cpp $(LIB) -static-libstdc++ -static-libgcc

unit: tests/unit.cpp $(LIB) $(HDR)
	$(CXX) $(CXXFLAGS) -g -fsanitize=address,undefined -fno-sanitize-recover=all -o $@ tests/unit.cpp $(LIB)

# Leak checking is off: it needs ptrace, which container builds usually don't allow.
test: unit
	ASAN_OPTIONS=detect_leaks=0 ./unit

clean:
	rm -f inkbubble unit

.PHONY: test clean
