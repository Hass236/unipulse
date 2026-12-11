(function (root) {
  'use strict';

  function createEmbedder(pipeline, {model='Xenova/multilingual-e5-small', prefix='query: ', revision}={}) {
    let loading;
    return async function embed(appeals, onProgress = () => {}) {
      if (!loading) {
        let lastPercent = -1;
        loading = pipeline('feature-extraction', model, {
          ...(revision && {revision}),
          dtype: 'q8',
          progress_callback: event => {
            if (event.status === 'progress' && event.file.endsWith('.onnx')) {
              const percent = Math.round(event.progress);
              if (percent !== lastPercent) {
                lastPercent = percent;
                onProgress('Загружаем модель: ' + percent + '%');
              }
            }
          }
        }).catch(error => {
          loading = undefined;
          throw error;
        });
      }

      const extractor = await loading;
      const texts = appeals.map(appeal => appeal.text
        .replace(/^(?:здравствуйте|добрый день)[,.! ]+/i, '')
        .replace(/(?:[.!?]\s*)?(?:проверьте, пожалуйста|подскажите, куда обратиться|к кому можно обратиться)\s*[.!?]*$/i, '')
        .trim() || appeal.text);
      const unique = [...new Set(texts)];
      const vectors = new Map();
      for (let offset = 0; offset < unique.length; offset += 16) {
        onProgress('Сравниваем смысл обращений: ' + Math.round(offset / unique.length * 100) + '%');
        const batch = unique.slice(offset, offset + 16);
        const output = await extractor(batch.map(text => prefix + text), {
          pooling: 'mean',
          normalize: true
        });
        const width = output.dims[1];
        batch.forEach((text, index) => {
          vectors.set(text, output.data.subarray(index * width, (index + 1) * width));
        });
      }
      return new Map(appeals.map((appeal, index) => [appeal.appeal_id, vectors.get(texts[index])]));
    };
  }

  if (typeof module !== 'undefined') module.exports = { createEmbedder };
  else root.UniPulseEmbeddings = { createEmbedder };
})(globalThis);
