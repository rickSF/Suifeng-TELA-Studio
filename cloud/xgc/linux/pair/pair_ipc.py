"""Linux-only, same UID. One bounded request and reply on a private socket."""
import asyncio
import json
import os
import socket
import stat
import struct
import sys

from pair_core import (PREFIX, RUNDIR, SOCKET, Refused, check_id, checked_response,
                       parse, require)


def check_directory():
    require(sys.platform == "linux", 503)
    info = os.stat(RUNDIR, follow_symlinks=False)
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and stat.S_IMODE(info.st_mode) == 0o700, 503)


def same_user(writer):
    sock = writer.get_extra_info("socket")
    require(sock.family == socket.AF_UNIX, 503)
    _, uid, _ = struct.unpack("3i", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    require(uid == os.geteuid(), 503)


def line(obj):
    raw = json.dumps(obj, separators=(",", ":")).encode("ascii")
    require(len(raw) <= 1024, 503)
    return raw + b"\n"


def issue_request(tickets, raw):
    data = parse(raw)
    if set(data) == {"instanceId", "challenge"}:
        return tickets.portal.approve(data["instanceId"], data["challenge"])
    require(set(data) == {"instanceId", "audience"}, 400)
    return tickets.issue(data["instanceId"], data["audience"])


async def handle_issue(tickets, reader, writer):
    try:
        same_user(writer)
        raw = await asyncio.wait_for(reader.readuntil(b"\n"), 1)
        try:
            reply = issue_request(tickets, raw[:-1])
        except Refused as exc:
            reply = {"status": exc.status}
        writer.write(line(reply))
        await asyncio.wait_for(writer.drain(), 1)
    except Exception:
        pass  # Never log raw framing exceptions or payloads.
    finally:
        writer.close()


async def _issue(iid, audience):
    check_directory()
    require(audience in PREFIX)
    reader, writer = await asyncio.open_unix_connection(SOCKET, limit=1024)
    try:
        same_user(writer)
        writer.write(line({"instanceId": check_id(iid), "audience": audience}))
        await writer.drain()
        raw = (await reader.readuntil(b"\n"))[:-1]
        if parse(raw) == {"status": 429}:
            raise Refused(429)
        return checked_response(iid, audience, raw)
    finally:
        writer.close()


async def issue(iid, audience):
    try:
        return await asyncio.wait_for(_issue(iid, audience), 2)
    except Refused:
        raise
    except Exception:
        raise Refused(503) from None


async def approve_portal(iid, state):
    from portal_core import challenge
    async def send():
        check_directory()
        reader, writer = await asyncio.open_unix_connection(SOCKET, limit=1024)
        try:
            same_user(writer)
            writer.write(line({"instanceId":check_id(iid),"challenge":challenge(state)}))
            await writer.drain()
            data = parse((await reader.readuntil(b"\n"))[:-1])
            require(set(data)=={"ok"} and data["ok"] is True,401)
        finally:
            writer.close()
    try:
        await asyncio.wait_for(send(),2)
    except Refused:
        raise
    except Exception:
        raise Refused(503) from None
