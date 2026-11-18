/** Provider delivery is distinct from the upstream lyric source. */
export interface LyricsDelivery {
  readonly provider: 'spicy';
  readonly trackId: string;
}

export interface CreditPerson {
  readonly name: string;
  readonly url?: string;
}

export interface LyricsAttribution {
  readonly provider: string;
  readonly source?: string;
  readonly uploader?: CreditPerson;
  readonly maker?: CreditPerson;
}
