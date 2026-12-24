#!/usr/bin/env python3
"""
Build a sherpa-onnx keyword file for the Victor wake words.

Usage:
  python scripts/kws-keywords.py <tokens.txt> <bpe.model> <output.txt> [phrase ...]

This is a build-time helper only. The app does not need Python at runtime.
Default phrases: VICTOR, HEY VICTOR
"""
import sys
from pathlib import Path

def main():
    if len(sys.argv) < 4:
        print(__doc__)
        return 1
    tokens_path, bpe_path, out_path = sys.argv[1:4]
    phrases = sys.argv[4:] or ["VICTOR", "HEY VICTOR"]
    try:
        import sentencepiece as spm
    except ImportError:
        print("Please run: python -m pip install sentencepiece")
        return 1
    sp = spm.SentencePieceProcessor()
    sp.load(str(bpe_path))
    lines = []
    for phrase in phrases:
        pieces = sp.encode(phrase.upper(), out_type=str)
        lines.append(" ".join(pieces))
    Path(out_path).write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("Wrote", out_path)
    for line in lines:
        print(" ", line)
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
