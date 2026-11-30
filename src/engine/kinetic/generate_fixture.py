"""Regenerate numerical references with the Desktop project's Python environment.

Usage: <desktop-venv-python> -B generate_fixture.py <desktop-repository>
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(sys.argv[1]).resolve()))
from marea.kinetic.sim import Glyph, LineSim
from marea.kinetic.presets import BUILTIN

GLYPHS = [Glyph(ch, 2 + i * 0.6, 3, 0.6, 5, i) for i, ch in enumerate("test")]
TIMES = [0.6, 1.65, 2.06, 2.5, 3.2, 4.213, 6.0]
CHANNELS = ("x", "y", "rotation", "scale_x", "scale_y", "alpha", "split_sep", "split_angle", "flash", "vx", "vy")
references = []
for preset in BUILTIN:
    if preset.params.behavior == "semantic":
        continue
    sim = LineSim(GLYPHS, [(5, 2, 3)], preset.params, 234, (0, 0, 10, 10))
    samples = []
    for time in TIMES:
        frame = sim.state_at(time)
        samples.append({"time": time, **{key: getattr(frame, key).tolist() for key in CHANNELS}})
    references.append({"id": preset.id, "samples": samples})
Path(__file__).with_name("desktop.fixture.json").write_text(json.dumps(references, indent=2) + "\n", encoding="utf-8")
