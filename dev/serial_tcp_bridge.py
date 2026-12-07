"""Forward a serial port to one TCP client at a time, on 127.0.0.1.

Docker Desktop on Windows cannot pass a COM port into a container; the test
stack in this directory connects to this bridge instead.

Usage: python serial_tcp_bridge.py COM8 7000   (needs: pip install pyserial)
"""
import socket
import sys
import threading

import serial

port, tcp_port = sys.argv[1], int(sys.argv[2])
ser = serial.Serial()
ser.port = port
ser.baudrate = 115200
ser.timeout = 0.1
# Deasserted before opening, so the ESP32-C6 USB-Serial-JTAG does not reset.
ser.dtr = False
ser.rts = False
ser.open()

srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", tcp_port))
srv.listen(1)
print(f"bridging {port} on 127.0.0.1:{tcp_port}", flush=True)

while True:
    conn, addr = srv.accept()
    print(f"client {addr}", flush=True)
    alive = True

    def tcp_to_serial():
        global alive
        while alive:
            try:
                data = conn.recv(1024)
            except OSError:
                data = b""
            if not data:
                alive = False
                break
            ser.write(data)

    threading.Thread(target=tcp_to_serial, daemon=True).start()
    while alive:
        data = ser.read(4096)
        if data:
            try:
                conn.sendall(data)
            except OSError:
                alive = False
    conn.close()
    print("client gone", flush=True)
