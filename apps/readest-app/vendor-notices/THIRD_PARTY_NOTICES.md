# Third-party notices

Readest loads the following assets for local OCR.

## Runtime packages

- `onnxruntime-web` 1.29.0 provides inference on the CPU with WebAssembly and on graphics cards with WebGPU. It is licensed under the [MIT License](LICENSE-MIT.txt). Copyright Microsoft Corporation. The build includes the full [upstream notices](https://github.com/microsoft/onnxruntime/blob/v1.29.0/ThirdPartyNotices.txt) as `ONNXRUNTIME-ThirdPartyNotices.txt` alongside this file.
- The PP-OCR line recognizer prepares its input and reads its output the way [`paddleocr`](https://github.com/x3zvawq/paddleocr.js) 1.2.0 does (MIT License).
- `tesseract.js` 7.0.0 and `tesseract.js-core` 7.0.0 provide OCR. Both are licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). The full license for both packages and the models below ships as `LICENSE-APACHE-2.0.txt` alongside this file.
- `@tesseract.js-data/<language>` 1.0.0 provides the pinned Tesseract traineddata files. The packages declare the [MIT License](LICENSE-MIT.txt), are attributed to Balearica and contributors, and are sourced from [naptha/tessdata](https://github.com/naptha/tessdata).

## Remote models

The model files are fetched at runtime from one pinned revision, `bc261c022e06abc9ebeb9fb9b1503cb82b6e6c2b`, of [`WhiteHades/manga-ocr-browser`](https://huggingface.co/WhiteHades/manga-ocr-browser/tree/bc261c022e06abc9ebeb9fb9b1503cb82b6e6c2b). It holds the files below with their licenses and a `NOTICE` naming each source. Each model stores its weights as float16, which load as float32, and each recognizer returns only the likeliest character of each step and its probability; the dictionaries are unchanged.

- `Kellenok/PP-OCRv6_manga` v0.3, `det/manga_det.onnx`, `rec/manga_rec.onnx` and `ppocrv6_dict.txt`, revision `d65838996a00ef6b1c73ca3a700d7a8c5fbbef8a`. Attribution: Kellenok, fine-tuned from PaddlePaddle's PP-OCRv6 tiny detector and small recognizer on Manga109-s; PaddlePaddle and PaddleOCR contributors. License: [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). [Source model](https://huggingface.co/Kellenok/PP-OCRv6_manga/tree/d65838996a00ef6b1c73ca3a700d7a8c5fbbef8a).
- PaddlePaddle's PP-OCRv5 mobile recognizers for Thai and Tamil: `PaddlePaddle/th_PP-OCRv5_mobile_rec_onnx`, revision `1d4adbbafb1034a2fd6618498575b81ea7b69f69`, and `PaddlePaddle/ta_PP-OCRv5_mobile_rec_onnx`, revision `0db89798af0d5218fad9ea7ace0557526e9077f1`, each with its `inference.onnx`; and their dictionaries `ppocrv5_th_dict.txt` and `ppocrv5_ta_dict.txt` from PaddleOCR, commit `b03f46425e8ff4442b268ce449e3eef758146cd4`. Attribution: PaddlePaddle and PaddleOCR contributors. License: [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).
