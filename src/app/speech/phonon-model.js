/**
 * The Phonon 31M files the app loads, pinned to one commit and one hash each.
 * To move to a new commit, update BASE and recompute every hash:
 *   openssl dgst -sha384 -binary <file> | base64
 */
const BASE =
  "https://huggingface.co/gradium/phonon-31m-en/resolve/92741c5b07d085ff840e26fea8ce43110b87852f/";

export const PHONON_MODEL_FILES = Object.freeze({
  config: {
    url: `${BASE}config.json`,
    integrity:
      "sha384-Dejs/jd6s7dcki5Cuj0+RKQrJ89A/+iGiCpyhLGSAoFjVY/gLGDyzjXwtuE+484q",
  },
  tokenizer: {
    url: `${BASE}tokenizer.json`,
    integrity:
      "sha384-1UzWNIHHgFwWvYEGHnkBTQsCA7hw9JZets8lU7jmvzaEfGFKJ4sgXsqveoWEajXY",
  },
  voice: {
    url: `${BASE}default-voice.safetensors`,
    integrity:
      "sha384-IHbOQgUZYI4WIh65UV6ZGVHq3p0W8YB2PAiZA0z4AbtnMdOOf7CAVAdwownWDmhT",
  },
  weights: {
    url: `${BASE}model.q8.gguf`,
    integrity:
      "sha384-EDNxI2616Xa9SJ1OMImOwAxKklwmHkx8VKHmxuttPDoz9bDQwiEeLcn5tAG3ORW+",
  },
});
