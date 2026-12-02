# Third-party notices

The local viewer is the unmodified, pinned `@google/model-viewer` 4.1.0 distribution:

- Official project and version: https://github.com/google/model-viewer/tree/v4.1.0
- Official documentation: https://modelviewer.dev/docs/
- Distribution: https://unpkg.com/@google/model-viewer@4.1.0/dist/model-viewer.min.js
- SHA-256: `8367184a607fbe07a78b650c0d359e5ebbd96f7e2b22f95f761f559b63430386`
- Size: 979,139 bytes
- Google model-viewer: Apache-2.0; full text in `model-viewer-LICENSE.txt`.

The upstream bundle retains its original copyright and SPDX/license comments. Bundled components include Lit (BSD-3-Clause), Three.js (MIT), fflate 0.8.2 (MIT), and the embedded meshoptimizer decoder (MIT). Their license texts are included in `lit-LICENSE.txt`, `three-LICENSE.txt`, `fflate-LICENSE.txt`, and `meshoptimizer-LICENSE.txt`. The licenses permit redistribution subject to their stated notice conditions. No model assets from the upstream project are distributed here.

The viewer is loaded from this directory only when a visitor requests a model. The application validates self-contained baseline GLB files before preview and does not distribute or use CDN decoder services. Documentation URLs in this notice are source references, not runtime requests.
