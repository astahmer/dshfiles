# koipond

From [Himanshu-Sangshetti/koipond](https://github.com/Himanshu-Sangshetti/koipond/tree/c651e3f4b17ed8900469607b3fade7da2722fc3f), commit `c651e3f4b17ed8900469607b3fade7da2722fc3f`, under the [MIT license](LICENSE). `look-natural.webp` is the project's Natural preview image (`.github/assets/look-natural.webp`).

Only the renderer, drawing and simulation modules are vendored. The DSH adapter in `../../pond-worker.ts` replaces the upstream React component and demo, and owns the frame loop and context. Changes to the vendor sources are limited to ESM import extensions, offscreen canvas types/allocation, accepting the worker's existing WebGL context, bounding the wave texture, and checking both render-target dimensions before skipping a props frame. The vendored source keeps upstream's type assumptions; the DSH integration is typechecked under the workspace's strict flags.

To update, compare the pinned files to the new revision, carry forward those changes, retain the MIT notice and verify actual moving pixels, reduced motion and a WebGL-unavailable browser in scratch DSH. Do not copy upstream wallpaper installers, global input handlers or the demo.
