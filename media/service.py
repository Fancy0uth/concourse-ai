"""Private loopback inference service. Run via scripts/with-media.mjs."""
import asyncio
import base64
import hmac
import ipaddress
import os
from pathlib import Path
import re
import sys
import threading
import time
import traceback

# Torch needs to register its CUDA DLLs before other Windows inference libraries.
try:
    import torch
except (ImportError, OSError):
    torch = None

# Keep the optional Windows CUDA wheel separate so that the normal CPU
# installation remains usable even on hosts with no NVIDIA adapter.
if (torch is not None and sys.platform == "win32" and torch.cuda.is_available()
        and os.environ.get("LIVEX_TTS_DEVICE") != "cpu"):
    wheel = Path(os.environ["LIVEX_RUNTIME"]) / "sherpa-cu"
    if (wheel / "sherpa_onnx/lib/onnxruntime_providers_cuda.dll").is_file():
        os.environ["PATH"] = str(Path(torch.__file__).parent / "lib") + os.pathsep + os.environ["PATH"]
        sys.path.insert(0, str(wheel))

from aiohttp import web
import numpy as np

from peer import Peer
from voice_pack import SAMPLES, wav_base64
from relay import relay_sdp
from speech import Speech, resample


ROOT = Path(os.environ["LIVEX_RUNTIME"]).resolve() / "models"
SECRET = os.environ.pop("LIVEX_MEDIA_KEY")
MAX_PEERS = 4


class Runtime:
    def __init__(self):
        self.peers = {}
        self.speech = self.translation = self.embeddings = self.ocr = None
        self.engines = {}
        self.ready = False
        self.limit = asyncio.Semaphore(3)

    def load(self):
        def init(key, factory, name=None):
            t = time.monotonic()
            try:
                instance = factory(ROOT)
                if name:
                    self.engines[key] = {"id": key, "name": name, "impl": instance}
                else:
                    setattr(self, key, instance)
                print(key, "loaded in", round(time.monotonic() - t, 2), "s", flush=True)
            except Exception:
                print(key, "unavailable", file=sys.stderr)
                traceback.print_exc(limit=6)
        init("speech", Speech)
        try:
            from ocr import PageReader
            init("ocr", PageReader)
        except ImportError:
            traceback.print_exc(limit=4)
        try:
            from language import Embeddings, Translation
            init("embeddings", Embeddings)
            init("translation", Translation)
        except ImportError:
            traceback.print_exc(limit=4)
        requested = os.getenv("LIVEX_ENGINE", "both")
        if os.getenv("LIVEX_AUDIO_ONLY") == "1":
            requested = "none"
        if torch is not None and requested in ("lite_avatar", "both") and (ROOT / "model.pb").is_file():
            try:
                from avatar import Avatar
                init("lite_avatar", Avatar, "LiteAvatar")
            except ImportError:
                traceback.print_exc(limit=4)
        if requested in ("lam_audio", "both"):
            try:
                from rig import LamAvatar
                init("lam_audio", LamAvatar, "LAM")
            except ImportError:
                traceback.print_exc(limit=4)
        if self.speech:
            try:
                self.speech.detector()
                self.speech.recognize_visit(np.zeros(16000, dtype=np.float32))
                self.speech.synthesize("您好。")
                self.speech.synthesize("Hello.")
            except Exception:
                self.speech = None
                traceback.print_exc(limit=4)
        if self.speech and self.speech.interpreter:
            try:
                self.speech.synthesize("こんにちは。", "ja")
                self.speech.synthesize("안녕하세요.", "ko")
            except Exception:
                self.speech.interpreter = None
                print("Optional interpreter voice unavailable", flush=True)
        self.ready = True
        print("LIVEX_READY", flush=True)

    @staticmethod
    def clean(text):
        text = re.sub(r"[\w.+-]+@[\w.-]+\.\w+", "[已脱敏]", text)
        return re.sub(r"(?<!\d)(?:\d[ .-]?){10,19}[Xx]?(?!\d)", "[已脱敏]", text)

    async def synthesize(self, text, language="auto", voice="auto"):
        async with self.limit:
            return await asyncio.to_thread(self.speech.synthesize, text, language, voice=voice)

    def status(self):
        choices = [{"id": e["id"], "name": e["name"], "device": e["impl"].device}
                   for e in self.engines.values()] if self.speech else []
        first = choices[0] if choices else {}
        return {
            "ready": self.ready, "video": bool(choices),
            "engine": first.get("name"), "device": first.get("device"), "engines": choices,
            "speech": self.speech is not None, "translation": self.translation is not None,
            "ttsDevice": self.speech.device if self.speech else None,
            "voiceIds": self.speech.voice_ids if self.speech else [],
            "englishAsr": bool(self.speech and self.speech.english),
            "contextAsr": bool(self.speech and self.speech.context),
            "reviewAsr": bool(self.speech and self.speech.reviewer),
            "embeddings": self.embeddings is not None,
            "ocr": self.ocr is not None,
            "languages": (["zh", "en", "ja", "ko"] if self.speech.interpreter else ["zh", "en"])
            if self.speech else [],
        }

    async def expire(self):
        while True:
            await asyncio.sleep(4)
            now = time.monotonic()
            for peer in list(self.peers.values()):
                setup_timeout = not peer.channel and now - peer.created > 22
                if setup_timeout or now - peer.touched > 90 or now - peer.created > 3600:
                    await peer.close()


def accepted_sdp(sdp, address):
    """Only accept the signaling client's own host candidates, no external relays."""
    peer = ipaddress.ip_address(address)
    peer = getattr(peer, "ipv4_mapped", None) or peer
    result = []
    for line in sdp.splitlines():
        if line.startswith("a=candidate:"):
            parts = line.split()
            if len(parts) < 8 or parts[2].lower() != "udp" or parts[7] != "host":
                continue
            try:
                host = ipaddress.ip_address(parts[4])
                if host != peer or not 1024 <= int(parts[5]) <= 65535:
                    continue
            except ValueError:
                continue
        result.append(line)
    return "\r\n".join(result) + "\r\n"


async def main():
    runtime = Runtime()
    shutdown = asyncio.Event()
    loop = asyncio.get_running_loop()

    async def request(req):
        if not hmac.compare_digest(req.headers.get("Authorization", ""), "Bearer " + SECRET):
            raise web.HTTPForbidden()
        try:
            path = req.path
            if path == "/ocr" and runtime.ocr and req.content_type == "image/jpeg":
                raw = await req.read()
                async with runtime.limit:
                    return web.json_response(await asyncio.to_thread(runtime.ocr.read, raw))
            limit = (200 if path == "/telephone" else 128) * 1024
            if req.content_length and req.content_length > limit:
                raise web.HTTPRequestEntityTooLarge(max_size=limit, actual_size=req.content_length)
            data = await req.json()
            if path == "/status":
                return web.json_response(runtime.status())
            if path in ("/preview-voice", "/offer", "/telephone"):
                voice = data.get("voice", "auto")
                if not runtime.speech or voice not in runtime.speech.voice_ids:
                    raise web.HTTPServiceUnavailable()
                if path == "/preview-voice":
                    language = data.get("language")
                    if language not in ("zh", "en"):
                        raise web.HTTPBadRequest()
                    samples = await runtime.synthesize(SAMPLES[language], language, voice)
                    return web.json_response({"wav": wav_base64(samples, 16000)})
            if path in ("/preview-guide", "/offer"):
                from wardrobe import Look
                try:
                    look = Look(data["look"]) if "look" in data else None
                except ValueError:
                    raise web.HTTPBadRequest()
                if path == "/preview-guide":
                    if not look:
                        raise web.HTTPBadRequest()
                    if "lam_audio" not in runtime.engines:
                        raise web.HTTPServiceUnavailable()
                    async with runtime.limit:
                        draw = runtime.engines["lam_audio"]["impl"].preview
                        jpeg = await asyncio.to_thread(draw, look)
                    return web.json_response({"jpeg": base64.b64encode(jpeg).decode("ascii")})
            if path == "/telephone" and runtime.speech:
                # Internal media service only. One 8 kHz, signed 16-bit mono
                # utterance, never a file path or an external audio URL.
                if data.get("direction") == "listen":
                    raw = base64.b64decode(data["pcm"], validate=True)
                    if not 2400 <= len(raw) <= 144000 or len(raw) % 2:
                        raise web.HTTPBadRequest()
                    pcm = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
                    async with runtime.limit:
                        text, lang = await asyncio.to_thread(
                            runtime.speech.recognize, resample(pcm, 8000)
                        )
                    return web.json_response({"text": runtime.clean(text), "lang": lang})
                if data.get("direction") == "speak":
                    text = runtime.clean(str(data["text"])[:240])
                    samples = await runtime.synthesize(text, voice=voice)
                    output = resample(samples, 16000, 8000)[:240000]
                    pcm = (np.clip(output, -0.99, 0.99) * 32767).astype("<i2").tobytes()
                    return web.json_response({"pcm": base64.b64encode(pcm).decode("ascii")})
                raise web.HTTPBadRequest()
            if path == "/offer" and runtime.speech:
                if len(runtime.peers) >= MAX_PEERS:
                    raise web.HTTPTooManyRequests()
                choice = data.get("engine") or next(iter(runtime.engines), None)
                if choice and choice not in runtime.engines:
                    raise web.HTTPServiceUnavailable()
                from wardrobe import GUIDES, DEFAULT
                guide = data.get("guide", DEFAULT)
                if not isinstance(guide, str) or guide not in GUIDES:
                    raise web.HTTPBadRequest()
                relay = data.get("relay")
                if look and (choice != "lam_audio" or look.base != guide):
                    raise web.HTTPBadRequest()
                places = data.get("places", [])
                if not isinstance(places, list) or len(places) > 24 or any(
                        not isinstance(v, str) or not re.fullmatch(r"[\u4e00-\u9fff]{2,9}", v) for v in places):
                    raise web.HTTPBadRequest()
                products = data.get("products", [])
                if (not isinstance(products, list) or len(products) > 12 or len(products) + len(places) > 24 or
                        any(not isinstance(v, str) or not re.fullmatch(r"[\u4e00-\u9fff]{3,9}", v) for v in products)):
                    raise web.HTTPBadRequest()
                peer = Peer(runtime, runtime.engines.get(choice), guide, data.get("dark") is True,
                            relay, look, voice, places, products, address=data.get("peer"))
                runtime.peers[peer.id] = peer
                try:
                    sdp = relay_sdp(data["sdp"], relay) if relay else accepted_sdp(data["sdp"], data["peer"])
                    answer = await asyncio.wait_for(peer.connect(sdp), timeout=12)
                    if relay:
                        answer["sdp"] = relay_sdp(answer["sdp"], relay)
                    return web.json_response(answer)
                except Exception:
                    await peer.close()
                    raise
            if path == "/close":
                peer = runtime.peers.get(data["id"])
                if peer:
                    await peer.close()
                return web.json_response({"ok": True})
            if path == "/translate" and runtime.translation:
                async with runtime.limit:
                    result = await asyncio.to_thread(runtime.translation.translate, data["text"], data["source"])
                return web.json_response(result)
            if path == "/embed" and runtime.embeddings:
                async with runtime.limit:
                    result = await asyncio.to_thread(runtime.embeddings.encode, data["texts"], data["query"])
                return web.json_response(result)
            raise web.HTTPServiceUnavailable()
        except web.HTTPException:
            raise
        except Exception as exc:
            print("Media request failed", req.path, type(exc).__name__, flush=True)
            raise web.HTTPBadRequest() from None

    app = web.Application(client_max_size=2500000)
    app.router.add_post("/{operation}", request)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    print("LIVEX_MEDIA", runner.addresses[0][1], flush=True)

    def parent_pipe():
        # stdin is held open by our Node parent. EOF prevents orphan GPU jobs.
        sys.stdin.buffer.read()
        if not loop.is_closed():
            loop.call_soon_threadsafe(shutdown.set)

    threading.Thread(target=parent_pipe, daemon=True).start()
    loader = asyncio.create_task(asyncio.to_thread(runtime.load))
    expiry = asyncio.create_task(runtime.expire())
    try:
        await shutdown.wait()
    finally:
        expiry.cancel()
        await asyncio.gather(*[p.close() for p in list(runtime.peers.values())])
        await runner.cleanup()
        await loader


if __name__ == "__main__":
    asyncio.run(main())
