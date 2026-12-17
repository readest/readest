export type AnnotationToolType =
  | 'copy'
  | 'copylink'
  | 'highlight'
  | 'annotate'
  | 'search'
  | 'dictionary'
  | 'contextdictionary'
  | 'xray'
  | 'askai'
  | 'systemdictionary'
  | 'vocabulary'
  | 'translate'
  | 'tts'
  | 'proofread'
  | 'share'
  | 'shareqr'
  | 'quotecard';

// A toolbar entry: a tool, or a separator that groups the tools around it.
export type AnnotationToolbarItem = AnnotationToolType | 'separator';
