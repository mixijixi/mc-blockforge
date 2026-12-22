import { convertRgbaToVoxels } from './pixel-converter.js';

self.onmessage = ({data}) => {
  try {
    const result = convertRgbaToVoxels(data);
    // Keep the full preview but never transfer a partial build.
    if (result.truncated) result.voxels = [];
    self.postMessage({result}, [result.previewRgba.buffer]);
  } catch (error) {
    self.postMessage({error: error.message});
  }
};
