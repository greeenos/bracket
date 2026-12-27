# Lighter's own signer library comes from its Python SDK (the same 1.3.2 the Mac app's library is from); only that file is kept.
FROM python:3.13-slim AS sdk
RUN pip install --no-cache-dir --no-deps --target /sdk lighter-sdk==1.3.2 \
 && echo "94e528bfd965801de24a5feb7fd63730c120455bce0989b7c54abb62c9d6e69e  /sdk/lighter/signers/lighter-signer-linux-amd64.so" | sha256sum -c

FROM python:3.13-slim
WORKDIR /app
RUN pip install --no-cache-dir aiohttp==3.* cryptography==46.* && useradd -u 10001 -M bracket && mkdir /data && chown bracket /data
COPY --from=sdk /sdk/lighter/signers/lighter-signer-linux-amd64.so /app/signer.so
COPY serve.py test_serve.py ./
RUN python test_serve.py  # the order checks: a broken one stops the build
COPY www ./www
USER bracket
ENV PYTHONUNBUFFERED=1 DATA=/data WWW=/app/www
CMD ["python", "serve.py"]
