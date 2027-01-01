# The pinned compiler. Blood is pre-alpha: another version may refuse the sources or build other bytes.
FROM ubuntu:24.04
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl clang lld \
 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://github.com/anomalyco/blood/releases/download/v0.0.30/blood-0.0.30-linux-x86_64.tar.gz -o /tmp/blood.tar.gz \
 && echo "634709a5df3dcea0b6922ad6d48c426cfe92987f1457c4a13e678ab4915cf1ab  /tmp/blood.tar.gz" | sha256sum -c - \
 && mkdir -p /opt/blood \
 && tar -xzf /tmp/blood.tar.gz -C /opt/blood \
 && rm /tmp/blood.tar.gz
ENV PATH=/opt/blood:$PATH
WORKDIR /src
COPY package.blood tokens.blood ./
RUN blood check . && blood test
RUN blood build tokens.root --emit cdylib --target wasm32-unknown-unknown -o /tokens.wasm
CMD ["base64", "-w0", "/tokens.wasm"]
