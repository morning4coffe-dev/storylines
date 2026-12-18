// The browser's file chooser where there is no showOpenFilePicker (Firefox, Safari, every phone browser). Uno opens an
// <input type="file"> there and waits for its "change", which never comes when the writer cancels: the browser only
// says "cancel". The wait never ended, so "Add picture", "Choose picture" and the other choosers did nothing until the
// page was reloaded. This chooser does what Uno's does, and also answers "no file" ("0") when the chooser is cancelled.
(function () {
    function chooseFiles(multiple, targetPath, accept) {
        return new Promise(function (resolve, reject) {
            var input = document.createElement("input");
            input.type = "file";
            input.multiple = multiple;
            input.accept = accept;
            var answered = false;
            input.addEventListener("cancel", function () {
                if (!answered) {
                    answered = true;
                    resolve("0");
                }
            });
            input.addEventListener("change", async function () {
                if (answered) {
                    return;
                }
                answered = true;
                try {
                    var folder = targetPath.endsWith("/") ? targetPath : targetPath + "/";
                    var names = new Set();
                    var duplicate = 0;
                    var files = input.files || [];
                    for (var i = 0; i < files.length; i++) {
                        var file = files[i];
                        var bytes = new Uint8Array(await file.arrayBuffer());
                        var name = file.name;
                        if (names.has(name)) {
                            name = duplicate + "_" + name;
                            duplicate++;
                        }
                        names.add(file.name);
                        FS.writeFile(folder + name, bytes);
                    }
                    resolve(String(files.length));
                } catch (error) {
                    reject(error);
                }
            });
            input.click();
        });
    }
    chooseFiles.storylines = true;

    // Uno defines its picker when it loads, which may be after this script: try again until it's there.
    function replaceUnoChooser() {
        var pickers = globalThis.Windows && globalThis.Windows.Storage && globalThis.Windows.Storage.Pickers;
        var openPicker = pickers && pickers.FileOpenPicker;
        if (!openPicker || typeof openPicker.uploadPickFilesAsync !== "function") {
            return false;
        }
        if (!openPicker.uploadPickFilesAsync.storylines) {
            openPicker.uploadPickFilesAsync = chooseFiles;
        }
        return true;
    }

    if (!replaceUnoChooser()) {
        var tries = 0;
        var timer = setInterval(function () {
            if (replaceUnoChooser() || ++tries > 600) {
                clearInterval(timer);
            }
        }, 100);
    }
})();

// Whether the browser can choose a folder (a Scrivener project's .scriv): Chromium's File System Access API. Elsewhere
// the import asks for a .zip of it.
globalThis.storylinesPickers = {
    canPickFolder: function () {
        return typeof globalThis.showDirectoryPicker === "function";
    },
    // Whether anything here can drag a file onto the window (a mouse, pen or trackpad): not a touch-only device.
    hasFinePointer: function () {
        return !!(globalThis.matchMedia && globalThis.matchMedia("(any-pointer: fine)").matches);
    },
};

// A folder dropped on the window (a Scrivener project, gap plan task 6). The app's drop hands every dropped item over
// as a file, so a folder can't be read from it; the browser's own handle for it is kept here, from the drop itself (it
// can only be asked for then), until the next drop. armDroppedFolder(name) lets the next folder picker answer with
// that folder at once, without showing a picker, so the app gets it as a folder it can read. It answers once: the
// picker goes back to the browser's own when that call comes, when the app disarms it (whatever happened in between),
// or after a few seconds at the latest, so a later folder pick never gets an old dropped folder.
(function () {
    var dropped = [];
    var disarm = null;
    document.addEventListener("drop", function (e) {
        dropped = [];
        var items = e.dataTransfer ? e.dataTransfer.items : null;
        if (!items) return;
        for (var i = 0; i < items.length; i++) {
            var item = items[i];
            if (item.kind === "file" && typeof item.getAsFileSystemHandle === "function")
                dropped.push(item.getAsFileSystemHandle().catch(function () { return null; }));
        }
    }, true);
    globalThis.storylinesPickers.disarmDroppedFolder = function () {
        if (disarm) disarm();
    };
    globalThis.storylinesPickers.armDroppedFolder = async function (name) {
        globalThis.storylinesPickers.disarmDroppedFolder();
        try {
            for (var i = 0; i < dropped.length; i++) {
                var handle = await dropped[i];
                if (handle && handle.kind === "directory" && handle.name === name) {
                    var original = globalThis.showDirectoryPicker;
                    var timer = 0;
                    var patched = async function () {
                        globalThis.storylinesPickers.disarmDroppedFolder();
                        return handle;
                    };
                    disarm = function () {
                        if (globalThis.showDirectoryPicker === patched) globalThis.showDirectoryPicker = original;
                        clearTimeout(timer);
                        disarm = null;
                    };
                    globalThis.showDirectoryPicker = patched;
                    timer = setTimeout(globalThis.storylinesPickers.disarmDroppedFolder, 5000);
                    return true;
                }
            }
        } catch (error) {
            globalThis.storylinesPickers.disarmDroppedFolder();
            throw error;
        }
        return false;
    };
})();
