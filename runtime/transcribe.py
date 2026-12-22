"""Decode a bounded batch of in-memory WAVs with an installed local Whisper model."""
import base64
import io
import json
import sys

import numpy as np
from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio


def recognize(model, encoded):
    audio = decode_audio(io.BytesIO(base64.b64decode(encoded, validate=True)), sampling_rate=16000)
    if not 1600 <= len(audio) <= 16000 * 65 or np.sqrt(np.mean(audio ** 2)) < 0.002:
        return ""
    segments, _ = model.transcribe(
        audio, language="zh", beam_size=5, vad_filter=True,
        vad_parameters={"min_speech_duration_ms": 150, "speech_pad_ms": 300},
        condition_on_previous_text=False, initial_prompt="以下是普通话简体中文对话。"
    )
    return "".join(s.text for s in segments if s.avg_logprob > -1.15).strip()


if __name__ == "__main__":
    items = json.load(sys.stdin)
    model = WhisperModel(sys.argv[1], device="cpu", compute_type="int8",
                         cpu_threads=4, local_files_only=True)
    results = []
    for item in items:
        try:
            results.append(recognize(model, item))
        except (ValueError, RuntimeError, OSError):
            results.append("")
    print(json.dumps(results))
