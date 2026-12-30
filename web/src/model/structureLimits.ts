import sceneContract from "../../../src/pretty_lattice/structures/scene_contract.json";

export const MEDIUM_STRUCTURE_ATOM_COUNT =
  sceneContract.structureSizeTiers.mediumFromAtomCount;
export const LARGE_STRUCTURE_ATOM_COUNT =
  sceneContract.structureSizeTiers.largeFromAtomCount;
export const MAX_STRUCTURE_UPLOAD_BYTES = sceneContract.previewLimits.maxUploadBytes;
