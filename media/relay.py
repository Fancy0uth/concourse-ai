"""Candidate filtering for the operator-configured, relay-only deployment."""
from ipaddress import ip_address


def relay_sdp(sdp, settings):
    # The private HTTP service obtains these from the deployment, never from a browser.
    address = ip_address(settings["ip"])
    low = int(settings["minPort"])
    high = int(settings["maxPort"])
    if address.version != 4 or not 1024 <= low <= high <= 65535:
        raise ValueError("Unexpected relay configuration")
    lines = []
    count = 0
    for line in sdp.splitlines():
        if line.startswith("a=candidate:"):
            parts = line.split()
            if len(parts) < 8 or parts[2].lower() != "udp" or parts[6:8] != ["typ", "relay"]:
                continue
            try:
                if ip_address(parts[4]) != address or not low <= int(parts[5]) <= high:
                    continue
            except ValueError:
                continue
            # Suppress the related host / server-reflexive address on both legs.
            line = " ".join(parts[:8]) + " raddr 0.0.0.0 rport 0"
            count += 1
        elif line.startswith("c="):
            line = "c=IN IP4 0.0.0.0"
        elif line.startswith("a=rtcp:"):
            line = "a=rtcp:9 IN IP4 0.0.0.0"
        elif line.startswith("a=remote-candidates:"):
            continue
        elif line.startswith("m="):
            fields = line.split()
            if len(fields) >= 3 and fields[1] != "0":
                fields[1] = "9"
                line = " ".join(fields)
        lines.append(line)
    if count == 0:
        raise ValueError("No authorized relay candidate")
    return "\r\n".join(lines) + "\r\n"
