// Browser storage for Storylines. Uno keeps the app's local folder in IndexedDB (IDBFS): it loads it at
// startup and copies changes back every few seconds. These helpers flush right away after a save, and when the
// tab is hidden or closed, so a reload never loses the last few seconds of writing.
//
// One editing tab: every tab holds its own in-memory copy of the files and writes all of it back, so two tabs
// would overwrite each other's work. The first tab takes the "storylines-editor" Web Lock and is the only one
// that writes; any other tab never writes to IndexedDB and shows "open in another tab". Choosing "Use it here"
// asks the editing tab to save, flush and step aside, then reloads to read the latest files.
//
// Persistent storage: browsers may clear "best effort" storage (Safari after 7 days without a visit, Chromium
// under disk pressure). The app asks for persistent storage after the first save.
(function () {
    const lockName = "storylines-editor";
    const channelName = "storylines-editor";
    let readOnly = false;
    let releaseLock = null;
    let releaseRequested = null;
    let syncfsGuarded = false;
    let writeChain = Promise.resolve();
    let onLeaving = null;
    let onHidden = null;
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(channelName) : null;

    // Uno's own periodic copy and ours both go through FS.syncfs(false, ...). Once this tab may not write, the
    // write direction becomes a no-op; reading (populate = true) still works.
    function guardSyncfs() {
        if (syncfsGuarded || typeof FS === "undefined" || typeof FS.syncfs !== "function")
            return;
        const original = FS.syncfs.bind(FS);
        FS.syncfs = function (populate, callback) {
            if (typeof populate === "function") {
                callback = populate;
                populate = false;
            }
            if (!populate && readOnly) {
                if (callback)
                    callback(null);
                return;
            }
            if (populate)
                return original(populate, callback);
            // One write at a time: Uno's periodic copy and ours overlapped ("2 FS.syncfs operations in flight at
            // once"), and an overlapping write can fail and report that the latest changes weren't stored.
            writeChain = writeChain.then(function () {
                return new Promise(function (done) {
                    original(false, function (error) {
                        try {
                            if (callback)
                                callback(error);
                        } finally {
                            done();
                        }
                    });
                });
            });
        };
        syncfsGuarded = true;
    }

    function syncfs() {
        return new Promise(function (resolve, reject) {
            if (typeof FS === "undefined" || typeof IDBFS === "undefined") {
                reject(new Error("Browser storage is not available."));
                return;
            }
            FS.syncfs(false, function (error) {
                if (error) {
                    reject(new Error("Browser storage could not be written (errno " + error.errno + ")."));
                } else {
                    resolve();
                }
            });
        });
    }

    if (channel) {
        channel.onmessage = function (event) {
            if (event.data && event.data.type === "release" && releaseLock && releaseRequested) {
                releaseRequested();
            }
        };
    }

    globalThis.storylinesStorage = {
        flush: function () {
            if (readOnly)
                return Promise.resolve();
            return syncfs();
        },
        // Writes everything back, then starts the app again (a new language is read as the app starts).
        reload: async function () {
            try {
                await globalThis.storylinesStorage.flush();
            } finally {
                location.reload();
            }
        },
        flushInBackground: function () {
            globalThis.storylinesStorage.flush().catch(function (error) {
                console.error("Storylines: " + error.message);
            });
        },

        // "owner" when this tab may edit, "busy" when another tab is editing, "unsupported" when the browser has
        // no Web Locks (then this tab edits, as before).
        acquireEditor: function () {
            guardSyncfs();
            if (!navigator.locks || typeof navigator.locks.request !== "function")
                return Promise.resolve("unsupported");
            return new Promise(function (resolve) {
                navigator.locks.request(lockName, { ifAvailable: true }, function (lock) {
                    if (!lock) {
                        readOnly = true;
                        resolve("busy");
                        return undefined;
                    }
                    resolve("owner");
                    return new Promise(function (release) { releaseLock = release; });
                }).catch(function (error) {
                    console.error("Storylines: " + error.message);
                    resolve("unsupported");
                });
            });
        },

        // Called by the app with a function that saves, then calls releaseEditor.
        onReleaseRequested: function (callback) {
            releaseRequested = callback;
        },

        // The editing tab steps aside: write everything back, stop writing, give up the lock.
        releaseEditor: async function () {
            try {
                await syncfs();
            } finally {
                readOnly = true;
                if (releaseLock) {
                    const release = releaseLock;
                    releaseLock = null;
                    release();
                }
            }
        },

        // From a tab showing "open in another tab": ask the editor to step aside, wait for the lock, reload.
        takeOver: function () {
            if (channel)
                channel.postMessage({ type: "release" });
            if (!navigator.locks) {
                location.reload();
                return;
            }
            navigator.locks.request(lockName, function () {
                location.reload();
                return new Promise(function () { });
            });
        },

        isReadOnly: function () {
            return readOnly;
        },

        // The app's "save now" for when the tab is hidden (a tab switch, a phone switching apps, a reload or a
        // close all start that way), and its answer to "is there writing not stored yet?" as the page unloads.
        onHidden: function (callback) {
            onHidden = callback;
        },
        onLeaving: function (callback) {
            onLeaving = callback;
        },

        // "persisted", "denied" or "unsupported".
        requestPersistence: async function () {
            if (!navigator.storage || typeof navigator.storage.persist !== "function")
                return "unsupported";
            try {
                if (await navigator.storage.persisted())
                    return "persisted";
                return (await navigator.storage.persist()) ? "persisted" : "denied";
            } catch (error) {
                console.error("Storylines: " + error.message);
                return "unsupported";
            }
        },
        persistenceState: async function () {
            if (!navigator.storage || typeof navigator.storage.persisted !== "function")
                return "unsupported";
            try {
                return (await navigator.storage.persisted()) ? "persisted" : "denied";
            } catch (error) {
                return "unsupported";
            }
        },

        // Saves bytes as a download. The view is copied before returning (it is only valid during the call).
        download: function (fileName, view, mimeType) {
            const bytes = view.slice();
            const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
            const link = document.createElement("a");
            link.href = url;
            link.download = fileName;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
        },
    };

    document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "hidden") {
            if (onHidden && !readOnly) {
                try {
                    onHidden();
                } catch (error) {
                    console.error("Storylines: " + error.message);
                }
            }
            globalThis.storylinesStorage.flushInBackground();
        }
    });
    // Writing that isn't stored yet (typed in the last second or two) asks the browser to confirm leaving: the
    // save has already started, so staying a moment keeps it.
    window.addEventListener("beforeunload", function (event) {
        if (!onLeaving || readOnly)
            return;
        let unsaved = false;
        try {
            unsaved = onLeaving();
        } catch (error) {
            console.error("Storylines: " + error.message);
        }
        if (unsaved) {
            event.preventDefault();
            event.returnValue = "";
        }
    });
    window.addEventListener("pagehide", function () {
        globalThis.storylinesStorage.flushInBackground();
    });
})();
