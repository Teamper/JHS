export interface BencodeDictionary extends Map<string, BencodeValue> {}
export type BencodeValue = number | Uint8Array | BencodeValue[] | BencodeDictionary;
