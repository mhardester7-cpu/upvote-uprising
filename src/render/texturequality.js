// The anisotropic filtering level new textures are created with.
//
// Set by the quality preset (graphics.js) before the world is built, and read
// by every module that makes a repeating surface texture, so the floor and
// ceiling are filtered at the preset's level from their very first upload
// instead of being re-uploaded once the preset lands. Kept dependency-free so
// headless tests can import any texture module.

let anisotropy = 4;

export function setTextureAnisotropy(value) {
  const n = Math.round(Number(value));
  anisotropy = Number.isFinite(n) && n >= 1 ? Math.min(16, n) : 1;
}

export function textureAnisotropy() {
  return anisotropy;
}
