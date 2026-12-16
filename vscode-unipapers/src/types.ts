export interface ZoteroCreator {
  creatorType: string;
  firstName?: string;
  lastName?: string;
  name?: string;
}

export interface ZoteroTag {
  tag: string;
  type?: number;
}

export interface ZoteroCollectionData {
  key: string;
  version: number;
  name: string;
  parentCollection: string | false;
  relations?: Record<string, unknown>;
}

export interface ZoteroCollection {
  key: string;
  version: number;
  meta?: {
    numCollections?: number;
    numItems?: number;
  };
  data: ZoteroCollectionData;
}

export interface ZoteroEnclosureLink {
  href: string;
  type?: string;
  title?: string;
  length?: number;
}

export interface ZoteroAnnotationPosition {
  pageIndex: number;
  rects: Array<[number, number, number, number]>;
}

export interface ZoteroItemData {
  key: string;
  version: number;
  itemType: string;
  title?: string;
  creators?: ZoteroCreator[];
  abstractNote?: string;
  publicationTitle?: string;
  proceedingsTitle?: string;
  bookTitle?: string;
  publisher?: string;
  date?: string;
  DOI?: string;
  url?: string;
  extra?: string;
  collections?: string[];
  tags?: ZoteroTag[];
  parentItem?: string;
  // Note fields
  note?: string;
  // Attachment fields
  linkMode?: string;
  contentType?: string;
  filename?: string;
  // Annotation fields
  annotationType?: 'highlight' | 'underline' | 'note' | 'image' | string;
  annotationAuthorName?: string;
  annotationText?: string;
  annotationComment?: string;
  annotationColor?: string;
  annotationPageLabel?: string;
  annotationSortIndex?: string;
  annotationPosition?: string;
  dateAdded?: string;
  dateModified?: string;
  [key: string]: unknown;
}

export interface ZoteroItem {
  key: string;
  version: number;
  meta?: {
    creatorSummary?: string;
    parsedDate?: string;
    numChildren?: number;
  };
  links?: {
    self?: { href: string; type?: string };
    alternate?: { href: string; type?: string };
    up?: { href: string; type?: string };
    enclosure?: ZoteroEnclosureLink;
  };
  data: ZoteroItemData;
}

export interface ZoteroTagSummary {
  tag: string;
  meta?: {
    type?: number;
    numItems?: number;
  };
}

export interface ZoteroBatchWriteResponse {
  successful: Record<string, ZoteroItem | ZoteroCollection>;
  unchanged: Record<string, unknown>;
  failed: Record<string, { code: number; message: string }>;
}
