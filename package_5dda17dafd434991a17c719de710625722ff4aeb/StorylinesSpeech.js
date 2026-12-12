// Read aloud and dictation in the browser, through the Web Speech API. Each utterance and each listening session
// carries a number, so events from one that was stopped are ignored by the app.
globalThis.storylinesSpeech = (function () {
    const synth = globalThis.speechSynthesis;
    const Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
    let recognition = null;
    let keepAlive = 0;

    function findVoice(voiceId, lang) {
        const voices = synth.getVoices();
        if (voiceId) {
            const chosen = voices.find(function (v) { return v.voiceURI === voiceId; });
            if (chosen) {
                return chosen;
            }
        }
        if (!lang) {
            return null;
        }
        const primary = lang.split("-")[0].toLowerCase();
        return voices.find(function (v) { return v.lang.toLowerCase() === lang.toLowerCase() && v.default; })
            || voices.find(function (v) { return v.lang.toLowerCase() === lang.toLowerCase(); })
            || voices.find(function (v) { return v.lang.toLowerCase().split(/[-_]/)[0] === primary; })
            || null;
    }

    return {
        canSpeak: function () {
            return !!synth && typeof globalThis.SpeechSynthesisUtterance === "function";
        },

        canListen: function () {
            return !!Recognition;
        },

        // Voices load late in some browsers: wait for them briefly.
        voices: async function () {
            if (!synth) {
                return "[]";
            }
            if (synth.getVoices().length === 0) {
                await new Promise(function (resolve) {
                    const timer = setTimeout(resolve, 1500);
                    synth.addEventListener("voiceschanged", function () {
                        clearTimeout(timer);
                        resolve();
                    }, { once: true });
                });
            }
            return JSON.stringify(synth.getVoices().map(function (v) {
                return { id: v.voiceURI, name: v.name, lang: v.lang };
            }));
        },

        speak: function (id, text, voiceId, rate, lang, onWord, onEnd) {
            synth.cancel();
            clearInterval(keepAlive);
            const utterance = new SpeechSynthesisUtterance(text);
            const voice = findVoice(voiceId, lang);
            if (voice) {
                utterance.voice = voice;
                utterance.lang = voice.lang;
            } else if (lang) {
                utterance.lang = lang;
            }
            utterance.rate = rate;
            utterance.onboundary = function (e) {
                if (e.name === undefined || e.name === "word") {
                    onWord(id, e.charIndex, e.charLength || 0);
                }
            };
            utterance.onend = function () {
                clearInterval(keepAlive);
                onEnd(id, "");
            };
            utterance.onerror = function (e) {
                clearInterval(keepAlive);
                onEnd(id, e.error === "interrupted" || e.error === "canceled" ? "canceled" : (e.error || "error"));
            };
            synth.speak(utterance);
            // Chrome stops some voices after about fifteen seconds of one utterance unless nudged.
            keepAlive = setInterval(function () {
                if (synth.speaking && !synth.paused) {
                    synth.pause();
                    synth.resume();
                }
            }, 10000);
        },

        stop: function () {
            clearInterval(keepAlive);
            if (synth) {
                synth.cancel();
            }
        },

        listen: function (id, lang, onHeard, onPhrase, onEnd) {
            if (recognition) {
                recognition.abort();
            }
            const current = new Recognition();
            recognition = current;
            current.continuous = true;
            current.interimResults = true;
            if (lang) {
                current.lang = lang;
            }
            let failure = "";
            current.onresult = function (e) {
                let heard = "";
                for (let i = e.resultIndex; i < e.results.length; i++) {
                    const result = e.results[i];
                    if (result.isFinal) {
                        onPhrase(id, result[0].transcript);
                    } else {
                        heard += result[0].transcript;
                    }
                }
                onHeard(id, heard);
            };
            current.onerror = function (e) {
                if (e.error !== "no-speech" && e.error !== "aborted") {
                    failure = e.error || "error";
                }
            };
            current.onend = function () {
                if (recognition === current) {
                    recognition = null;
                }
                onEnd(id, failure);
            };
            current.start();
        },

        stopListening: function () {
            if (recognition) {
                recognition.stop();
            }
        },
    };
})();
