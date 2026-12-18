# CARE-AI: Dr. Ricardo Costa nursing simulation

A chat-based standardized-patient simulation for practicing therapeutic communication with a fictional patient: Dr. Ricardo Costa, POD 4 after a Whipple for pancreatic cancer. The learner talks to him as the bedside nurse, by typing or speaking. Type "End scenario" to get a debrief against the learning objectives and critical actions.

**Live:** https://average-alex.github.io/care-ai-sim/

## Run it locally

```
git clone https://github.com/Average-Alex/care-ai-sim.git
cd care-ai-sim
python -m http.server 8000
```

Then open http://localhost:8000 in Chrome or Edge. You can also double-click `index.html`; the microphone works more reliably through the local server.

## AI setup

Open **Settings** in the app and choose a provider:

- **Google Gemini** (free, default): get a key at https://aistudio.google.com/apikey. Leave Model as `auto` and the app picks the newest Gemini Flash model.
- **Groq** (free): OpenAI's open model `openai/gpt-oss-120b`. Get a key at https://console.groq.com/keys
- **OpenAI**: GPT-6 (`gpt-6-astra`). Needs a paid API key.
- **OpenRouter** (free models such as `z-ai/glm-5.3:free`). Get a key at https://openrouter.ai/keys
- **Ollama** (local), or any OpenAI-compatible API.

Keys are saved only in your own browser's local storage. They are never stored in this repository.
