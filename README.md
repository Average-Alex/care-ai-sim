# CARE-AI: Dr. Ricardo Costa nursing simulation

A standardized-patient simulation for practicing therapeutic communication with a fictional patient: Dr. Ricardo Costa, POD 4 after a Whipple for pancreatic cancer. He appears as a live 3D face that talks back with a natural voice. The learner holds the **Space bar** to speak to him as the bedside nurse, or types. Say or type "End scenario" to get a debrief against the learning objectives and critical actions.

**Live:** https://average-alex.github.io/care-ai-sim/

## Run it locally

```
git clone https://github.com/Average-Alex/care-ai-sim.git
cd care-ai-sim
python -m http.server 8000
```

Then open http://localhost:8000 in Chrome or Edge. Opening `index.html` by double-clicking also works, but without the 3D face (browsers block loading it from a file) and with a less reliable microphone.

## AI setup

Open **Settings** in the app and choose a provider:

- **Google Gemini** (free, default): get a key at https://aistudio.google.com/apikey. Leave Model as `auto` and the app picks the newest Gemini Flash model. The same key gives Ricardo his natural voice.
- **Groq** (free): OpenAI's open model `openai/gpt-oss-120b`. Get a key at https://console.groq.com/keys
- **OpenAI**: GPT-6 (`gpt-6-astra`). Needs a paid API key.
- **OpenRouter** (free models such as `z-ai/glm-5.3:free`). Get a key at https://openrouter.ai/keys
- **Ollama** (local), or any OpenAI-compatible API.

Keys are saved only in your own browser's local storage. They are never stored in this repository.

## Credits

- 3D patient: [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox) avatar Male_Adult_05 and seated motion-capture animations (MIT licence; see [assets/LICENSE-rocketbox.txt](assets/LICENSE-rocketbox.txt)), retextured with a hospital gown, brown eyes and salt-and-pepper hair.
- Lip-sync: English word-to-viseme rules from [TalkingHead](https://github.com/met4citizen/TalkingHead) by Mika Suominen (MIT, [assets/lipsync-en.mjs](assets/lipsync-en.mjs)); Spanish rules and audio alignment are our own.
- 3D rendering: [three.js](https://threejs.org) (MIT), loaded from jsDelivr.
- Voices: Google Gemini speech models; [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (Apache 2.0) through [kokoro-js](https://www.npmjs.com/package/kokoro-js), running in the browser. Speech input: the browser's Web Speech API.
