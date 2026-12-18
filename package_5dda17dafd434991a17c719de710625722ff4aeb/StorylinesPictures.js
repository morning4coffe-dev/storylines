// Story bible pictures on the web (gap plan task 3). The browser decodes the file (turned the way the camera was
// held), shrinks it to at most maxEdge pixels on its longest side and writes it as JPEG, or as WebP when it has
// transparency (PNG where the browser can't write WebP). The app gets "<extension>:<base64>". Pictures are shown
// through toPng: the browser build of Skia can't decode JPEG or WebP.
globalThis.storylinesPictures = {
    normalize: async function (content, maxEdge) {
        // A copy: the view into the app's memory is only valid until the first await.
        const bytes = content.slice();
        const bitmap = await createImageBitmap(new Blob([bytes]), { imageOrientation: "from-image" });
        try {
            const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
            const width = Math.max(1, Math.round(bitmap.width * scale));
            const height = Math.max(1, Math.round(bitmap.height * scale));
            const transparent = globalThis.storylinesPictures.hasTransparency(bitmap);
            const canvas = new OffscreenCanvas(width, height);
            const context = canvas.getContext("2d");
            context.imageSmoothingEnabled = true;
            context.imageSmoothingQuality = "high";
            if (!transparent) {
                context.fillStyle = "#ffffff";
                context.fillRect(0, 0, width, height);
            }
            context.drawImage(bitmap, 0, 0, width, height);
            let blob;
            if (transparent) {
                blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.9 });
                if (blob.type !== "image/webp")
                    blob = await canvas.convertToBlob({ type: "image/png" });
            } else {
                blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
            }
            const extension = blob.type === "image/webp" ? ".webp" : blob.type === "image/png" ? ".png" : ".jpg";
            return extension + ":" + globalThis.storylinesPictures.toBase64(new Uint8Array(await blob.arrayBuffer()));
        } finally {
            bitmap.close();
        }
    },

    // For the screen: a PNG at most maxWidth pixels wide, turned the way the camera was held. Returns base64.
    toPng: async function (content, maxWidth) {
        const bytes = content.slice();
        const bitmap = await createImageBitmap(new Blob([bytes]), { imageOrientation: "from-image" });
        try {
            const scale = Math.min(1, maxWidth / bitmap.width);
            const width = Math.max(1, Math.round(bitmap.width * scale));
            const height = Math.max(1, Math.round(bitmap.height * scale));
            const canvas = new OffscreenCanvas(width, height);
            const context = canvas.getContext("2d");
            context.imageSmoothingEnabled = true;
            context.imageSmoothingQuality = "high";
            context.drawImage(bitmap, 0, 0, width, height);
            const blob = await canvas.convertToBlob({ type: "image/png" });
            return globalThis.storylinesPictures.toBase64(new Uint8Array(await blob.arrayBuffer()));
        } finally {
            bitmap.close();
        }
    },

    toBase64: function (bytes) {
        let text = "";
        for (let i = 0; i < bytes.length; i += 0x8000)
            text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return btoa(text);
    },

    // Sampled on a small copy: a picture with an alpha channel but every pixel opaque is a photo.
    hasTransparency: function (bitmap) {
        const canvas = new OffscreenCanvas(64, 64);
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.drawImage(bitmap, 0, 0, 64, 64);
        const pixels = context.getImageData(0, 0, 64, 64).data;
        for (let i = 3; i < pixels.length; i += 4) {
            if (pixels[i] < 250)
                return true;
        }
        return false;
    },
};
