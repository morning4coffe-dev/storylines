// How the web app was launched. The installed app's "Capture an idea" shortcut opens "./?capture": the app then
// starts in the Inbox with the capture box focused. The flag is taken once and dropped from the address, so a
// reload later starts where the writer left off instead.
globalThis.storylinesLaunch = {
    takeCaptureRequest: function () {
        var url = new URL(window.location.href);
        if (!url.searchParams.has("capture")) {
            return false;
        }
        url.searchParams.delete("capture");
        window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
        return true;
    },
    // "./?startup-timing" writes how long each step of starting the app took to the console.
    startupTimingRequested: function () {
        return new URL(window.location.href).searchParams.has("startup-timing");
    },
    // A Mac, iPhone or iPad keyboard, where Command takes the place of Ctrl: the same test Uno makes to decide which
    // key its text boxes take as the command key, so the app's shortcuts and the text box's always agree.
    appleKeyboard: function () {
        return /Mac|iPhone|iPad|iPod/.test(navigator.platform || "");
    },
};
