// On-device OCR in the browser for Storylines. The PaddleOCR models are downloaded once, checked against their
// pinned SHA-256, and kept in Cache Storage (not in the app's IndexedDB file system, which is held in memory).
// onnxruntime-web (ocr/ort.wasm.min.mjs and its WebAssembly) is loaded only when a page is first read.
// Pages never leave the browser.
(function () {
    "use strict";

    const CACHE_NAME = "storylines-ocr-models-v1";
    const sessions = new Map();
    const outputs = new Map();
    let runtime = null;
    let received = 0;

    function appBase() {
        return new URL("./", document.baseURI).href;
    }

    function loadRuntime() {
        if (!runtime) {
            runtime = import(new URL("ocr/ort.wasm.min.mjs", appBase()).href).then(function (ort) {
                ort.env.wasm.wasmPaths = new URL("ocr/", appBase()).href;
                // GitHub Pages can't send the headers threads need, so one thread.
                ort.env.wasm.numThreads = 1;
                return ort;
            }).catch(function (error) {
                runtime = null;
                throw error;
            });
        }
        return runtime;
    }

    async function sha256(bytes) {
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        return Array.from(new Uint8Array(digest), function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    }

    async function cached(url) {
        const cache = await caches.open(CACHE_NAME);
        return await cache.match(url);
    }

    async function verifiedBytes(url, size, hash) {
        const response = await cached(url);
        if (!response) {
            throw new Error("The OCR model " + url + " isn't downloaded.");
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length !== size || (await sha256(bytes)) !== hash.toLowerCase()) {
            throw new Error("The downloaded OCR model " + url + " doesn't match its pinned checksum.");
        }
        return bytes;
    }

    globalThis.storylinesOcr = {
        supported: function () {
            return typeof caches !== "undefined" && typeof crypto !== "undefined" && !!crypto.subtle
                && typeof WebAssembly !== "undefined";
        },

        isInstalled: async function (assetsJson) {
            const cache = await caches.open(CACHE_NAME);
            for (const asset of JSON.parse(assetsJson)) {
                if (!(await cache.match(asset.url))) {
                    return false;
                }
            }
            return true;
        },

        received: function () {
            return received;
        },

        install: async function (assetsJson) {
            received = 0;
            const cache = await caches.open(CACHE_NAME);
            for (const asset of JSON.parse(assetsJson)) {
                if (await cache.match(asset.url)) {
                    received += asset.bytes;
                    continue;
                }
                const response = await fetch(asset.url, { credentials: "omit" });
                if (!response.ok || !response.body) {
                    throw new Error("The OCR model download failed (HTTP " + response.status + ").");
                }
                const reader = response.body.getReader();
                const bytes = new Uint8Array(asset.bytes);
                let length = 0;
                for (;;) {
                    const chunk = await reader.read();
                    if (chunk.done) {
                        break;
                    }
                    if (length + chunk.value.length > asset.bytes) {
                        await reader.cancel();
                        throw new Error("The OCR model download is larger than expected.");
                    }
                    bytes.set(chunk.value, length);
                    length += chunk.value.length;
                    received += chunk.value.length;
                }
                if (length !== asset.bytes || (await sha256(bytes)) !== asset.sha256.toLowerCase()) {
                    throw new Error("The OCR model download doesn't match its pinned checksum, so it wasn't kept.");
                }
                await cache.put(asset.url, new Response(bytes, { headers: { "Content-Type": "application/octet-stream" } }));
            }
        },

        remove: async function (assetsJson) {
            const cache = await caches.open(CACHE_NAME);
            for (const asset of JSON.parse(assetsJson)) {
                await cache.delete(asset.url);
            }
        },

        readText: async function (url, size, hash) {
            return new TextDecoder("utf-8").decode(await verifiedBytes(url, size, hash));
        },

        open: async function (id, url, size, hash) {
            const bytes = await verifiedBytes(url, size, hash);
            const ort = await loadRuntime();
            const session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
            sessions.get(id)?.release();
            sessions.set(id, session);
        },

        // input: the float32 tensor as bytes (copied before the first await, while .NET keeps it pinned).
        run: async function (id, input, shapeJson) {
            const bytes = input.slice();
            const session = sessions.get(id);
            if (!session) {
                throw new Error("The OCR model isn't open.");
            }
            const ort = await loadRuntime();
            const tensor = new ort.Tensor("float32", new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4), JSON.parse(shapeJson));
            const results = await session.run({ [session.inputNames[0]]: tensor });
            const output = results[session.outputNames[0]];
            const data = output.data;
            outputs.set(id, new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)));
            const dims = Array.from(output.dims);
            tensor.dispose();
            for (const name of Object.keys(results)) {
                results[name].dispose();
            }
            return JSON.stringify(dims);
        },

        take: function (id, destination) {
            const data = outputs.get(id);
            outputs.delete(id);
            if (!data || data.length !== destination.byteLength) {
                throw new Error("The OCR model output doesn't fit.");
            }
            destination.set(data);
        },

        close: function (id) {
            sessions.get(id)?.release();
            sessions.delete(id);
            outputs.delete(id);
        },
    };
})();
