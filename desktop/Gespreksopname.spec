# Bouwt de Windows-app: pyinstaller Gespreksopname.spec
from PyInstaller.utils.hooks import collect_all

data = [("gespreksopname/ui", "ui"), ("gespreksopname/revisies.json", "gespreksopname"),
        ("../js/export.js", "js"), ("../js/review.js", "js"), ("../vendor/docx.umd.js", "vendor")]
bin_, verborgen = [], []
for pakket in ("faster_whisper", "ctranslate2", "sherpa_onnx", "sherpa_onnx_core", "webview", "av"):
    try:
        d, b, h = collect_all(pakket)
    except Exception:
        continue
    data += d; bin_ += b; verborgen += h

a = Analysis(["gespreksopname/__main__.py"], pathex=["."], datas=data, binaries=bin_,
             hiddenimports=verborgen + ["truststore", "gespreksopname.kern", "gespreksopname.server", "gespreksopname.omzetten"],
             excludes=["torch", "transformers", "tkinter", "matplotlib"])
exe = EXE(PYZ(a.pure), a.scripts, exclude_binaries=True, name="Gespreksopname", console=False, icon="icoon.ico")
COLLECT(exe, a.binaries, a.datas, name="Gespreksopname")
