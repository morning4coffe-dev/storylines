// Downloads for Storylines on the web. Format book hands its PDF or EPUB over as an ordinary browser download: it
// needs no file picker, so it can start after a long book took a while to make, when the click that asked for it is
// long past (a save picker opens only straight after a click).
globalThis.storylinesDownload = {
    save: function (fileName, contentType, content) {
        // A copy: the view into the app's memory is only valid during this call.
        const bytes = content.slice();
        const url = URL.createObjectURL(new Blob([bytes], { type: contentType }));
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        link.rel = "noopener";
        link.style.display = "none";
        document.body.appendChild(link);
        link.click();
        link.remove();
        // The browser reads the blob after the click returns; let it go once the download has surely started.
        setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    },
};
