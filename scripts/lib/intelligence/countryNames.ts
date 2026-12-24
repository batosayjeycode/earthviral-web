/**
 * Extra country names for the story-country evidence (aboutCountry.ts) only. Article filing
 * (detectCountry) keeps its own aliases: adding names there would move articles between
 * countries, which is a different decision.
 *
 * - OTHER_LANGUAGE_NAMES: tracked countries as the French, Portuguese, Spanish and Malay feeds
 *   write them. "Israël : Gadi Eisenkot…" (Le Monde) named no country before, so a story about
 *   Israel's government in French feeds could never be labelled.
 * - UNTRACKED: countries EarthViral has no hub for. A story about one of them (a Serbian factory
 *   blast, Venezuela's pardons, protests in Beirut) can only be labelled "world", and it needs
 *   to be seen to be: before, only tracked countries counted as evidence, so it never was.
 */

/** Tracked code → names in the feeds' other languages (English and Indonesian are in countries.ts). */
export const OTHER_LANGUAGE_NAMES: Record<string, string[]> = {
  US: [
    'États-Unis',
    'Etats-Unis',
    'Estados Unidos',
    'Amerika Syarikat',
    'américain',
    'américaine',
    'americano',
    'americana',
    'estadounidense',
  ],
  GB: [
    'Royaume-Uni',
    'Reino Unido',
    'britannique',
    'britânico',
    'británico',
    'Inglaterra',
    'Angleterre',
  ],
  IL: ['Israël', 'israélien', 'israélienne', 'israelense', 'israelí'],
  PS: [
    'Palestina',
    'palestinien',
    'palestinienne',
    'Gaza',
    'Cisjordanie',
    'Cisjordânia',
    'Cisjordania',
  ],
  CN: ['Chine', 'chinois', 'chinoise', 'chinês', 'chinesa', 'chino'],
  RU: ['Russie', 'russe', 'Rússia', 'Rusia', 'russo', 'ruso', 'Moscou'],
  UA: ['Ukraine', 'ukrainien', 'Ucrânia', 'Ucrania', 'ucraniano'],
  JP: ['Japon', 'japonais', 'Japão', 'Japón', 'japonés', 'japonês'],
  DE: ['Allemagne', 'allemand', 'Alemanha', 'Alemania', 'alemão', 'alemán'],
  IT: ['Italie', 'italien', 'Itália', 'Italia'],
  ES: ['Espagne', 'espagnol', 'Espanha', 'España', 'espanhol', 'Sepanyol'],
  FR: ['française', 'francês', 'Francia', 'francés'],
  BR: ['Brésil', 'brésilien', 'Brasil', 'brasileiro', 'brasileño'],
  IN: ['Inde', 'Índia'],
  IR: ['Irã', 'Irán', 'iranien'],
  KR: ['Corée du Sud', 'Coreia do Sul', 'Corea del Sur'],
  MX: ['Mexique', 'México', 'mexicain', 'mexicano'],
  AR: ['Argentine', 'argentin'],
  CA: ['Canadá', 'canadien'],
  TR: ['Turquie', 'Turquia', 'Turquía', 'turc'],
  EG: ['Égypte', 'Egito', 'Egipto'],
  SA: ['Arabie saoudite', 'Arábia Saudita', 'Arabia Saudita', 'Arab Saudi'],
  AE: ['Émirats arabes unis', 'Emirados Árabes', 'Emiratos Árabes'],
  ZA: ['Afrique du Sud', 'África do Sul', 'Sudáfrica'],
  AU: ['Australie', 'Austrália'],
  NZ: ['Nouvelle-Zélande', 'Nova Zelândia', 'Nueva Zelanda'],
  NL: ['Pays-Bas', 'Países Baixos', 'Países Bajos', 'Belanda'],
  PL: ['Pologne', 'Polônia', 'Polonia'],
  PH: ['Philippines', 'Filipinas', 'Filipina'],
  TH: ['Thaïlande', 'Tailândia', 'Tailandia'],
  VN: ['Viêt Nam', 'Vietnã'],
  TW: ['Taïwan', 'Taiwán'],
  SD: ['Soudan', 'Sudão', 'Sudán'],
  CO: ['Colombie', 'Colômbia'],
  NG: ['Nigéria'],
  PK: ['Paquistão', 'Pakistán'],
  SG: ['Singapour', 'Singapura', 'Singapur'],
  MY: ['Malaisie', 'Malásia', 'Malasia'],
  ID: ['Indonésie', 'Indonésia'],
};

/**
 * Countries without a hub: name, demonym, other-language names and capital. Ambiguous words are
 * left out ("Jordan", "Georgia", "Chad", "Mali", "Portuguese"; "Niger" is also a Nigerian state,
 * "Baku" an Indonesian word: "bahan baku").
 */
export const UNTRACKED: Record<string, string[]> = {
  LB: ['Lebanon', 'Lebanese', 'Liban', 'Líbano', 'Beirut', 'Beyrouth', 'Hezbollah'],
  SY: ['Syria', 'Syrian', 'Syrie', 'Síria', 'Siria', 'Damascus', 'Damas'],
  IQ: ['Iraq', 'Iraqi', 'Irak', 'Iraque', 'Baghdad', 'Bagdad'],
  AF: ['Afghanistan', 'Afghan', 'Afeganistão', 'Afganistán', 'Kabul', 'Taliban'],
  YE: ['Yemen', 'Yemeni', 'Yémen', 'Iêmen', 'Houthi', 'Houthis'],
  QA: ['Qatar', 'Qatari', 'Catar', 'Doha'],
  KW: ['Kuwait', 'Kuwaiti', 'Koweït'],
  OM: ['Oman', 'Omani', 'Omã', 'Muscat'],
  BH: ['Bahrain', 'Bahreïn', 'Bahrein'],
  JO: ['Jordanie', 'Jordânia', 'Amman'],
  RS: ['Serbia', 'Serbian', 'Serbie', 'Sérvia', 'Belgrade', 'Belgrado'],
  VE: ['Venezuela', 'Venezuelan', 'venezuelano', 'venezolano', 'Caracas', 'Maduro'],
  LK: ['Sri Lanka', 'Sri Lankan', 'Colombo'],
  CU: ['Cuba', 'Cuban', 'cubain', 'cubano', 'Havana', 'La Havane'],
  HT: ['Haiti', 'Haïti', 'Haitian', 'Port-au-Prince'],
  CL: ['Chile', 'Chilean', 'chileno', 'Santiago de Chile'],
  PE: ['Peru', 'Peruvian', 'Pérou', 'Perú', 'peruano'],
  BO: ['Bolivia', 'Bolivian', 'Bolivie', 'Bolívia'],
  EC: ['Ecuador', 'Ecuadorian', 'Équateur', 'Equador'],
  GR: ['Greece', 'Greek', 'Grèce', 'Grécia', 'Grecia', 'Athens'],
  PT: ['Portugal', 'Lisbon', 'Lisbonne', 'Lisboa'],
  IE: ['Ireland', 'Irish', 'Irlande', 'Irlanda', 'Dublin'],
  SE: ['Sweden', 'Swedish', 'Suède', 'Suécia', 'Suecia', 'Stockholm'],
  NO: ['Norway', 'Norwegian', 'Norvège', 'Noruega', 'Oslo'],
  DK: ['Denmark', 'Danish', 'Danemark', 'Dinamarca', 'Copenhagen', 'Greenland', 'Groenland'],
  FI: ['Finland', 'Finnish', 'Finlande', 'Finlândia', 'Helsinki'],
  CH: ['Switzerland', 'Swiss', 'Suisse', 'Suíça', 'Suiza', 'Geneva', 'Genève', 'Zurich'],
  AT: ['Austria', 'Austrian', 'Autriche', 'Áustria', 'Vienna', 'Vienne'],
  BE: ['Belgium', 'Belgian', 'Belgique', 'Bélgica', 'Brussels', 'Bruxelles'],
  CZ: ['Czech Republic', 'Czechia', 'Czech', 'Prague'],
  HU: ['Hungary', 'Hungarian', 'Hongrie', 'Hungria', 'Hungría', 'Budapest'],
  RO: ['Romania', 'Romanian', 'Roumanie', 'Romênia', 'Rumania', 'Bucharest'],
  BG: ['Bulgaria', 'Bulgarian', 'Bulgarie'],
  HR: ['Croatia', 'Croatian', 'Croatie', 'Croácia', 'Zagreb'],
  BY: ['Belarus', 'Belarusian', 'Biélorussie', 'Bielorrússia', 'Minsk'],
  AM: ['Armenia', 'Armenian', 'Arménie', 'Yerevan'],
  AZ: ['Azerbaijan', 'Azerbaijani', 'Azerbaïdjan'],
  KZ: ['Kazakhstan', 'Kazakh', 'Astana'],
  MM: ['Myanmar', 'Burma', 'Burmese', 'Birmanie', 'Yangon', 'Naypyidaw'],
  KH: ['Cambodia', 'Cambodian', 'Cambodge', 'Kemboja', 'Phnom Penh'],
  LA: ['Laos', 'Laotian', 'Vientiane'],
  NP: ['Nepal', 'Nepalese', 'Népal', 'Kathmandu'],
  KP: [
    'North Korea',
    'North Korean',
    'Corée du Nord',
    'Coreia do Norte',
    'Korea Utara',
    'Pyongyang',
  ],
  MN: ['Mongolia', 'Mongolian', 'Mongolie', 'Ulaanbaatar'],
  ET: ['Ethiopia', 'Ethiopian', 'Éthiopie', 'Etiópia', 'Etiopía', 'Addis Ababa'],
  SO: ['Somalia', 'Somali', 'Somalie', 'Mogadishu'],
  LY: ['Libya', 'Libyan', 'Libye', 'Líbia', 'Libia'],
  TN: ['Tunisia', 'Tunisian', 'Tunisie', 'Tunísia', 'Túnez'],
  DZ: ['Algeria', 'Algerian', 'Algérie', 'Argélia', 'Argelia', 'Algiers'],
  MA: ['Morocco', 'Moroccan', 'Maroc', 'Marrocos', 'Marruecos', 'Rabat'],
  GH: ['Ghana', 'Ghanaian', 'Accra'],
  UG: ['Uganda', 'Ugandan', 'Ouganda', 'Kampala'],
  TZ: ['Tanzania', 'Tanzanian', 'Tanzanie', 'Dar es Salaam'],
  RW: ['Rwanda', 'Rwandan', 'Kigali'],
  CD: ['Congo', 'Congolese', 'Kinshasa'],
  ZW: ['Zimbabwe', 'Zimbabwean', 'Harare'],
  SN: ['Senegal', 'Senegalese', 'Sénégal', 'Dakar'],
  CM: ['Cameroon', 'Cameroonian', 'Cameroun', 'Yaoundé'],
  CI: ["Côte d'Ivoire", 'Ivory Coast', 'Abidjan'],
  ML: ['Bamako'],
  FJ: ['Fiji', 'Fijian'],
  PG: ['Papua New Guinea'],
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const matcher = (names: string[]) =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.map(escapeRe).join('|')})(?![\\p{L}\\p{N}])`, 'iu');

const OTHER_LANGUAGE = Object.entries(OTHER_LANGUAGE_NAMES).map(([code, names]) => ({
  code,
  re: matcher(names),
}));
const UNTRACKED_MATCHERS = Object.entries(UNTRACKED).map(([code, names]) => ({
  code,
  re: matcher(names),
}));

/** Tracked countries named in another language. */
export const otherLanguageMentions = (text: string): string[] =>
  OTHER_LANGUAGE.filter((m) => m.re.test(text)).map((m) => m.code);

/** Parts of tracked countries that contain an untracked country's name. */
const INSIDE_TRACKED =
  /\b(?:Northern Ireland|Irlande du Nord|Irlanda do Norte|Irlanda del Norte)\b/giu;

/** Untracked countries named (ISO codes, never a tracked one). */
export const untrackedMentions = (text: string): string[] => {
  const t = text.replace(INSIDE_TRACKED, ' ');
  return UNTRACKED_MATCHERS.filter((m) => m.re.test(t)).map((m) => m.code);
};

/** An ISO code EarthViral can't file a story under, so "world" is the only label for it. */
export const isUntrackedCode = (code: string): boolean => Object.hasOwn(UNTRACKED, code);
