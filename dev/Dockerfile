# Test-only wrapper: socat turns the TCP stream from serial_tcp_bridge.py into
# a pty at /tmp/ttyACM0, restarted in a loop so a dropped connection acts like
# unplugging the receiver.
FROM wmbus2mqtt:local
USER root
RUN apk add --no-cache socat
USER node
ENTRYPOINT ["/sbin/tini", "--", "sh", "-c", "(while true; do socat pty,link=/tmp/ttyACM0,raw,echo=0 tcp:host.docker.internal:7000; sleep 2; done) & exec node dist/main.js"]
