// Add a voice attribute to the marks that a role table resolved. The engine
// reads the voice from the mark, so the sentence is spoken in its character's
// voice rather than the language's single default.
export const injectMarkVoices = (ssml: string, voices: Map<string, string>): string =>
  ssml.replace(/<mark\b([^>]*)>/g, (tag: string, attrs: string) => {
    const name = /\bname="([^"]*)"/.exec(attrs)?.[1];
    const voice = name ? voices.get(name) : undefined;
    if (!voice) return tag;
    if (/\svoice="[^"]*"/.test(tag)) return tag.replace(/\svoice="[^"]*"/, ` voice="${voice}"`);
    return tag.replace(/\s*\/?>$/, (tail: string) => ` voice="${voice}"${tail.trimStart()}`);
  });
