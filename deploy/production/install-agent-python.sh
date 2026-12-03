#!/bin/sh
set -eu

requirements=${1:?Usage: install-agent-python.sh <requirements>}

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates python3-venv poppler-utils tesseract-ocr tesseract-ocr-chi-sim
rm -rf /var/lib/apt/lists/*

/usr/bin/python3 -m venv /opt/localapp-python
python=/opt/localapp-python/bin/python
"$python" -m pip --isolated install --no-input --no-cache-dir --only-binary=:all: -r "$requirements"
"$python" -m pip check
"$python" -I -c 'import sys, pypdf, pdfplumber, reportlab, pypdfium2, docx, openpyxl, markitdown, pdfminer, mammoth, pandas; assert sys.version_info >= (3, 10)'
