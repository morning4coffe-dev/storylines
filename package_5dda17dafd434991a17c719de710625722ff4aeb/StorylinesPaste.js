// A picture pasted in the web app (gap plan task 8). The browser gives a pasted picture only to the page's paste event,
// never to the clipboard the app reads, so a paste that is a picture with no words is kept here and the app is told
// (BrowserPaste.OnPicturePasted); it takes the picture when it puts it in the chapter. A paste with words is left to the
// text box, as before.
globalThis.storylinesPaste = {
    pending: null,

    onPaste: function (event) {
        const data = event.clipboardData;
        if (!data || (data.getData("text/plain") || "").length > 0) {
            return;
        }
        let picture = null;
        for (const item of data.items || []) {
            if (item.kind === "file" && item.type.startsWith("image/")) {
                picture = item.getAsFile();
                if (picture) {
                    break;
                }
            }
        }
        if (!picture) {
            return;
        }
        // The text box would paste nothing: the picture goes in instead.
        event.preventDefault();
        event.stopImmediatePropagation();
        globalThis.storylinesPaste.pending = picture;
        globalThis.storylinesPaste.notify();
    },

    notify: async function () {
        try {
            const exports = await globalThis.Module.getAssemblyExports("Storylines.Uno");
            exports.Storylines.Uno.BrowserPaste.OnPicturePasted();
        } catch (e) {
            console.error("Storylines: the pasted picture couldn't be passed to the app: " + e);
        }
    },

    // The picture's bytes as base64 ("" when there is none); taken, so a second call gives "".
    takePicture: async function () {
        const picture = globalThis.storylinesPaste.pending;
        globalThis.storylinesPaste.pending = null;
        if (!picture) {
            return "";
        }
        return globalThis.storylinesPictures.toBase64(new Uint8Array(await picture.arrayBuffer()));
    },
};

// Captured at the page before the text box's own handler sees the paste.
document.addEventListener("paste", globalThis.storylinesPaste.onPaste, true);
