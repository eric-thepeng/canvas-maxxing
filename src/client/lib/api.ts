let token = "";

export function setToken(value: string) {
  token = value;
}

export function getToken() {
  return token;
}

export function assetUrl(id: string) {
  return `/api/assets/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`;
}

export function rawUrl(filePath: string) {
  return `/api/raw?path=${encodeURIComponent(filePath)}&token=${encodeURIComponent(token)}`;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (init?.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(path, { ...init, headers });
  if (response.status === 401) {
    location.reload();
    throw new Error("Session expired");
  }
  if (!response.ok) throw new Error((await response.text()) || response.statusText);
  return (await response.json()) as T;
}

export async function uploadFile(file: File) {
  const dataBase64 = await blobToBase64(file);
  return api<{ asset: { id: string; mime: string; name: string } }>("/api/assets", {
    method: "POST",
    body: JSON.stringify({ filename: file.name, mime: file.type || "application/octet-stream", dataBase64 }),
  });
}

function blobToBase64(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result || "");
      resolve(value.slice(value.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
