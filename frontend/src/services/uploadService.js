import { validateImageFile } from "../utils/validation";
import { api } from "./api";

const IDB_NAME = "luckystar_media_store";
const IDB_STORE = "uploaded_images";

function openMediaDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: "url" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function cacheInIndexedDB(url, dataUrl) {
  try {
    const db = await openMediaDb();
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put({ url, dataUrl, savedAt: Date.now() });
  } catch {
  }
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Failed to read image file."));
    reader.readAsDataURL(file);
  });
}

const uploadService = {
  async uploadImage(file, folder = "general", onProgress) {
    const validationErr = validateImageFile(file);
    if (validationErr) {
      throw new Error(validationErr);
    }

    onProgress?.(15);

    const formData = new FormData();
    formData.append("images", file);
    formData.append("folder", folder);

    // Huwag i-force ang 'application/json' kung naka-default ang api client;
    // hayaan ang browser/axios na mag-set ng multipart/form-data boundary.
    const { data } = await api.post("/upload", formData, {
      headers: { "Content-Type": undefined },
      onUploadProgress: (event) => {
        if (event.total) {
          const pct = Math.min(90, Math.max(20, Math.round((event.loaded / event.total) * 90)));
          onProgress?.(pct);
        }
      },
    });

    const uploadedUrl = Array.isArray(data?.urls) ? data.urls[0] : data?.url;
    if (!uploadedUrl) {
      throw new Error("Server did not return a Cloudinary image URL.");
    }

    try {
      const dataUrl = await fileToDataUrl(file);
      await cacheInIndexedDB(uploadedUrl, dataUrl);
    } catch {
    }

    onProgress?.(100);
    return uploadedUrl;
  },
};

export {
  fileToDataUrl,
  uploadService,
};