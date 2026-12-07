FROM python:3.13-slim-bookworm
RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/* \
    && tesseract --list-langs | grep -qx eng \
    && for tool in pdfinfo pdftotext pdftoppm tesseract; do command -v "$tool" > /dev/null || exit 1; done
ENV OMP_THREAD_LIMIT=1
WORKDIR /app
COPY container/report.py report.py
USER 65534:65534
EXPOSE 8080
CMD ["python", "report.py"]
