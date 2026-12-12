# Third-party notices: on-device OCR in the browser

## ONNX Runtime Web 1.31.1

`ort.wasm.min.mjs`, `ort-wasm-simd-threaded.mjs` and `ort-wasm-simd-threaded.wasm` are unmodified files from the
npm package [`onnxruntime-web@1.31.1`](https://www.npmjs.com/package/onnxruntime-web/v/1.31.1) (`dist/`).
SHA-256:

- `ort.wasm.min.mjs`: `c21d9c326d453a4a61398270c804d5979e118540597cb0c07f7b3d64e6098234`
- `ort-wasm-simd-threaded.mjs`: `30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3`
- `ort-wasm-simd-threaded.wasm`: `4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d`

MIT License

Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## PaddleOCR PP-OCRv6 models

The models are not shipped with the app. They are downloaded on first use from the PaddlePaddle organization on
Hugging Face (`PP-OCRv6_tiny_det_onnx`, `PP-OCRv6_tiny_rec_onnx`, `PP-OCRv6_small_det_onnx`,
`PP-OCRv6_small_rec_onnx`), pinned to a revision and checked against their SHA-256 (see
`src/Storylines.Ocr/OcrModelCatalog.cs`). They are licensed under the Apache License 2.0 by the PaddlePaddle Authors.
