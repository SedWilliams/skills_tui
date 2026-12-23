// The bundle replaces every `Intl.Segmenter` with the class below, so this file takes the real one apart from its name.
const { Segmenter } = Intl;

/** Intl.Segmenter, created on first use. Loading its Unicode data takes about 9 ms, and most sessions never need it. */
export class LazySegmenter {
  private segmenter?: Intl.Segmenter;
  private readonly args: ConstructorParameters<typeof Intl.Segmenter>;

  constructor(...args: ConstructorParameters<typeof Intl.Segmenter>) {
    this.args = args;
  }

  segment(text: string): Intl.Segments {
    this.segmenter ??= new Segmenter(...this.args);
    return this.segmenter.segment(text);
  }
}
