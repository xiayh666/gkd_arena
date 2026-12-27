"""Render the private site configs without contacting DNS or reading credentials."""
import argparse
from ipaddress import IPv4Address
from pathlib import Path
import re
from uuid import UUID

HERE = Path(__file__).resolve().parent


def render(root: Path, hostname: str, tunnel: UUID, *, peer_interface: str = "",
           peer_interfaces: str = "", peer_tcp: str = "", peer_tailscale: bool = False):
    if peer_interface and not re.fullmatch(r"[A-Za-z0-9_.-]{1,15}", peer_interface):
        raise ValueError("Invalid interface name")
    if peer_interfaces:
        names = dict.fromkeys(peer_interfaces.split(","))
        for name in names:
            if (not re.fullmatch(r"[A-Za-z0-9_.-]{1,15}", name) or name in (".", "..")
                    or name.startswith(("br-", "veth", "docker", "lo", "virbr", "podman"))):
                raise ValueError("Invalid optional peer interface")
        peer_interfaces = ",".join(names)
    if peer_tcp:
        host, _, port = peer_tcp.partition(":")
        address = IPv4Address(host)
        if (not address.is_private or address.is_loopback or address.is_unspecified
                or not re.fullmatch(r"[0-9]{1,5}", port) or not 1 <= int(port) <= 65535):
            raise ValueError("Use an appliance LAN IPv4 address and a port")
    root = root.resolve()
    if not re.fullmatch(r"/[A-Za-z0-9._/-]+", str(root)):
        raise ValueError("The site path must be safe for Nginx and YAML")
    labels = hostname.split(".")
    if len(labels) < 2 or len(hostname) > 253 or not all(
        re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels
    ):
        raise ValueError("Use a lower-case ASCII hostname, without a port or path")
    for directory in ["conf", "run"]:
        (root / directory).mkdir(exist_ok=True, mode=0o700)
    for filename in ("nginx.conf", "tunnel.yml", "accounts.env"):
        content = (HERE / (filename + ".in")).read_text()
        content = content.replace("@HOST@", hostname).replace("@ID@", str(tunnel))
        if filename == "accounts.env":
            if peer_interface:
                content += f"ARENA_PEER_INTERFACE={peer_interface}\n"
            if peer_interfaces:
                content += f"ARENA_PEER_INTERFACES={peer_interfaces}\n"
            if peer_tcp:
                content += f"ARENA_PEER_TCP={peer_tcp}\n"
            if peer_tailscale:
                content += "ARENA_PEER_TAILSCALE=1\n"
        target = root / "conf" / filename
        tmp = target.with_suffix(".next")
        with tmp.open("x") as stream:
            tmp.chmod(0o600)
            stream.write(content.replace("@ROOT@", str(root)))
        tmp.replace(target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("hostname")
    parser.add_argument("tunnel", type=UUID)
    parser.add_argument("--root", type=Path, default=Path.home() / "services/arena")
    parser.add_argument("--peer-interface", default="")
    parser.add_argument("--peer-interfaces", default="",
                        help="additional optional ICE interfaces, comma-separated exact names")
    parser.add_argument("--peer-tcp", default="")
    parser.add_argument("--peer-tailscale", action="store_true")
    args = parser.parse_args()
    render(args.root, args.hostname, args.tunnel, peer_interface=args.peer_interface,
           peer_interfaces=args.peer_interfaces,
           peer_tcp=args.peer_tcp, peer_tailscale=args.peer_tailscale)
