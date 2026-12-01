# Third-party notices

Readest loads the following assets for local OCR.

## Runtime packages

- `onnxruntime-web` 1.29.0 provides inference on the CPU with WebAssembly and on graphics cards with WebGPU. It is licensed under the [MIT License](LICENSE-MIT-ONNXRUNTIME.txt). Copyright Microsoft Corporation. Its complete upstream [third-party notices](ONNXRUNTIME-ThirdPartyNotices.txt) are included with the runtime assets.
- The PP-OCR line recognizer prepares its input and reads its output the way [`paddleocr`](https://github.com/x3zvawq/paddleocr.js) 1.2.0 does (MIT License).
- `tesseract.js` 7.0.0 and `tesseract.js-core` 7.0.0 provide OCR. Both are licensed under the [Apache License 2.0](LICENSE-APACHE-2.0.txt). The setup script also copies each package's license beside its generated runtime files.
- `@tesseract.js-data/<language>` 1.0.0 provides the pinned Tesseract traineddata files. The packages declare the [MIT License](LICENSE-MIT-TESSERACT-DATA.txt), are attributed to Balearica and contributors, and are sourced from [naptha/tessdata](https://github.com/naptha/tessdata).

## Remote models

The model files are fetched at runtime from one pinned revision, `409d69b73523c5555edd8ab885dac7ab2cb7a467`, of [`WhiteHades/manga-ocr-browser`](https://huggingface.co/WhiteHades/manga-ocr-browser/tree/409d69b73523c5555edd8ab885dac7ab2cb7a467). It holds the files below, unchanged unless stated, with their licenses and a `NOTICE` naming each source.

MangaOCR refinement uses the q8 encoder and decoder from `onnx-community/manga-ocr-base-ONNX`, revision `f9023406bb2f6b17df67bc4a327c56ecd20611f0`, and the vocabulary from `kha-white/manga-ocr-base`, revision `aa6573bd10b0d446cbf622e29c3e084914df9741`. Attribution: kha-white, MangaOCR contributors, and ONNX Community. License: [Apache License 2.0](LICENSE-APACHE-2.0.txt). WhiteHades rebuilt the graphs so the decoder reads one character at a time, and compressed the weights with gzip. For graphics cards, WhiteHades also quantized the encoder of the full-precision `kha-white/manga-ocr-base` weights to 4-bit blocks. The repository keeps the build script. Readest verifies the decompressed files.

- `Kellenok/PP-OCRv6_manga` v0.3, `det/manga_det.onnx`, `rec/manga_rec.onnx` and `ppocrv6_dict.txt`, revision `d65838996a00ef6b1c73ca3a700d7a8c5fbbef8a`. Attribution: Kellenok, fine-tuned from PaddlePaddle's PP-OCRv6 tiny detector and small recognizer on Manga109-s; PaddlePaddle and PaddleOCR contributors. License: [Apache License 2.0](LICENSE-APACHE-2.0.txt). [Source model](https://huggingface.co/Kellenok/PP-OCRv6_manga/tree/d65838996a00ef6b1c73ca3a700d7a8c5fbbef8a).
- PaddlePaddle's PP-OCRv5 mobile recognizers for Thai and Tamil: `PaddlePaddle/th_PP-OCRv5_mobile_rec_onnx`, revision `1d4adbbafb1034a2fd6618498575b81ea7b69f69`, and `PaddlePaddle/ta_PP-OCRv5_mobile_rec_onnx`, revision `0db89798af0d5218fad9ea7ace0557526e9077f1`, each with its `inference.onnx`; and their dictionaries `ppocrv5_th_dict.txt` and `ppocrv5_ta_dict.txt` from PaddleOCR, commit `b03f46425e8ff4442b268ce449e3eef758146cd4`. Attribution: PaddlePaddle and PaddleOCR contributors. License: [Apache License 2.0](LICENSE-APACHE-2.0.txt).
