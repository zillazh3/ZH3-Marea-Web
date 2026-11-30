"""Regenerate Desktop layout reference: python desktop-fixture.py <desktop-root>."""
import json
import sys

sys.path.insert(0, sys.argv[1])
from marea.model.lyrics import Lyrics, Line, Syllable
from marea.model.chroma import ChromaOptions
from marea.render.chroma import ChromaRenderer

lyrics = Lyrics([Line(1000, 4000, syllables=[
    Syllable("CHANGE", 1000, 2200, True),
    Syllable("THE", 2250, 2600, True),
    Syllable("WORLD", 2650, 4000, True),
])])
results = []
for size in [(240, 240), (320, 180), (180, 320)]:
    renderer = ChromaRenderer(lyrics, size, ChromaOptions(reduced=True))
    for card in renderer.cards:
        renderer._layout(card)
    results.append({"size": size, "cards": [{
        "begin": c.begin, "end": c.end, "sx": c.sx, "sy": c.sy,
        "top": c.top, "height": c.height, "seed": str(c.seed),
        "words": [{"text": w.text, "x": w.x, "y": w.y,
                   "width": w.width, "size": w.size} for w in c.words],
    } for c in renderer.cards]})
print(json.dumps(results, indent=2))
