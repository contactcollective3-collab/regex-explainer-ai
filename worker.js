// Runs the regex off the main thread, so app.js can terminate it if it hangs.
const MAX_MATCHES = 1000;

self.onmessage = (event) => {
  const { id, pattern, flags, text } = event.data;

  let regex;
  try {
    regex = new RegExp(pattern, flags);
  } catch (err) {
    self.postMessage({ id, error: err.message });
    return;
  }

  const matches = [];
  let truncated = false;
  let found;

  while ((found = regex.exec(text)) !== null) {
    if (matches.length === MAX_MATCHES) {
      truncated = true;
      break;
    }

    matches.push({
      index: found.index,
      end: found.index + found[0].length,
      text: found[0],
      groups: found.slice(1),
      named: { ...found.groups }
    });

    // Without g (or y), exec always returns the same match.
    if (!regex.global && !regex.sticky) break;

    // A zero-length match doesn't move lastIndex, so move it ourselves.
    if (found[0] === '') {
      const step = regex.unicode ? text.codePointAt(regex.lastIndex) : 0;
      regex.lastIndex += step > 0xffff ? 2 : 1;
    }
  }

  self.postMessage({ id, matches, truncated });
};