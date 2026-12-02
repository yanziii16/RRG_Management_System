import { api } from "./api";

const normalizeAccommodation = (item = {}) => {
  const isCottage =
    item.type === "cottage" ||
    String(item.category || "").toLowerCase() === "cottage" ||
    String(item.id || "").startsWith("cottage");

  const baseRate = Number(item.ratePerNight ?? item.rate_per_night ?? item.rate ?? 0);
  const rawDayUse = item.dayUseRates || item.day_use_rates || {};

  const dayUseRates = {
    Morning: Number(
      rawDayUse.Morning ?? rawDayUse.morning ?? item.morningRate ?? item.morning_rate ?? (isCottage ? baseRate : 0)
    ),
    Afternoon: Number(
      rawDayUse.Afternoon ?? rawDayUse.afternoon ?? item.afternoonRate ?? item.afternoon_rate ?? (isCottage ? baseRate : 0)
    ),
    Night: Number(
      rawDayUse.Night ?? rawDayUse.night ?? item.nightRate ?? item.night_rate ?? (isCottage ? baseRate : 0)
    ),
  };

  const statusText = String(item.status || "").toLowerCase();
  const isAvailable =
    typeof item.available === "boolean"
      ? item.available
      : item.active !== false && (statusText === "" || statusText === "available");

  return {
    ...item,
    name: item.name || item.room_number || item.title || "Accommodation",
    category: item.category || (isCottage ? "Cottage" : "Room"),
    bookingMode: item.bookingMode || item.booking_mode || (isCottage ? "day_use" : "overnight"),
    ratePerNight: baseRate,
    dayUseRates,
    available: isAvailable,
    isAvailable,
    amenities: Array.isArray(item.amenities) ? item.amenities : [],
    images: Array.isArray(item.images) ? item.images : [],
  };
};

const accommodationService = {
  async getAll(category) {
    const { data } = await api.get("/accommodations", {
      params: category && category !== "All" ? { category } : void 0,
    });
    const list = Array.isArray(data)
      ? data
      : data?.accommodations ?? data?.items ?? data?.data ?? [];
    return list.map(normalizeAccommodation);
  },
  async getById(id) {
    const { data } = await api.get(`/accommodations/${id}`);
    return normalizeAccommodation(data?.accommodation ?? data);
  },
  async create(payload) {
    const { data } = await api.post("/accommodations", payload);
    return normalizeAccommodation(data?.accommodation ?? data);
  },
  async update(id, payload) {
    const { data } = await api.put(`/accommodations/${id}`, payload);
    return normalizeAccommodation(data?.accommodation ?? data);
  },
  async remove(id) {
    await api.delete(`/accommodations/${id}`);
  },
  async checkAvailability(payload) {
    const { data } = await api.post("/availability/check", payload);
    return data;
  },
  async getFacilities() {
    const { data } = await api.get("/facilities");
    return Array.isArray(data) ? data : data?.facilities ?? data?.items ?? data?.data ?? [];
  },
  async createFacility(payload) {
    const { data } = await api.post("/facilities", payload);
    return data;
  },
  async updateFacility(id, payload) {
    const { data } = await api.put(`/facilities/${id}`, payload);
    return data;
  },
  async deleteFacility(id) {
    await api.delete(`/facilities/${id}`);
  },
  async getGallery() {
    const { data } = await api.get("/gallery");
    return Array.isArray(data) ? data : data?.gallery ?? data?.items ?? data?.data ?? [];
  },
  async addGalleryItem(payload) {
    const { data } = await api.post("/gallery", payload);
    return data;
  },
  async deleteGalleryItem(id) {
    await api.delete(`/gallery/${id}`);
  },
};

export { accommodationService };