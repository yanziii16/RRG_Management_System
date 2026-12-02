import { Link } from "react-router-dom";
import { SafeImage } from "../../components/common/SafeImage";
import { RESORT_MEDIA } from "../../data/mockData";
import { useReservations } from "../../hooks/useReservations";

const DEFAULT_SETTINGS = {
  resortName: "Luckystar Resort",
  tagline: "Relaxing stays and memorable moments",
  description:
    "Enjoy comfortable rooms, day-use cottages, and welcoming resort amenities for families and groups.",
  mission:
    "To deliver warm hospitality, clean spaces, and a stress-free getaway experience for every guest.",
  heroImageUrl: "",
  checkInTime: "2:00 PM",
  checkOutTime: "12:00 PM",
  dayUseHours: {
    Morning: "8:00 AM – 1:00 PM",
    Afternoon: "2:00 PM – 7:00 PM",
    Night: "8:00 PM – 6:00 AM",
  },
  phone: "",
  email: "",
  address: "",
};

const About = () => {
  const reservationContext = useReservations?.() || {};
  const rawSettings = reservationContext.settings || {};
  const settings = {
    ...DEFAULT_SETTINGS,
    ...rawSettings,
  };

  const rawDayUse = rawSettings.dayUseHours || rawSettings.day_use_hours || {};
  const dayUseHours = {
    Morning:
      rawDayUse.Morning ?? rawDayUse.morning ?? DEFAULT_SETTINGS.dayUseHours.Morning,
    Afternoon:
      rawDayUse.Afternoon ??
      rawDayUse.afternoon ??
      DEFAULT_SETTINGS.dayUseHours.Afternoon,
    Night: rawDayUse.Night ?? rawDayUse.night ?? DEFAULT_SETTINGS.dayUseHours.Night,
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-12">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 items-stretch">
        <div className="flex flex-col justify-center space-y-4">
          <p className="text-xs font-medium text-[#5A6D6B]">
            About {settings.resortName}
          </p>
          <h1
            className="text-2xl sm:text-4xl font-semibold text-[#152423] tracking-tight"
            style={{ textWrap: "balance" }}
          >
            {settings.tagline}
          </h1>
          <p className="text-sm sm:text-base text-[#435654] leading-relaxed">
            {settings.description}
          </p>
          <div className="pt-2">
            <h2 className="text-sm font-semibold text-[#152423]">Our Mission</h2>
            <p className="mt-1 text-sm text-[#5A6D6B] leading-relaxed">
              {settings.mission}
            </p>
          </div>
          <div className="pt-3 flex flex-wrap gap-3">
            <Link
              to="/accommodations"
              className="px-5 py-2.5 text-sm font-medium text-white bg-[#143E3B] rounded-lg hover:bg-[#0E2E2B] transition-colors"
            >
              Explore Accommodations
            </Link>
            <Link
              to="/booking"
              className="px-5 py-2.5 text-sm font-medium text-[#152423] bg-white border border-[#DCE5E3] rounded-lg hover:bg-[#F5F8F7] transition-colors"
            >
              Make a Reservation
            </Link>
          </div>
        </div>

        <div className="rounded-xl overflow-hidden border border-[#DCE5E3] bg-white">
          <SafeImage
            src={settings.heroImageUrl || RESORT_MEDIA.heroPool}
            alt="Luckystar Resort grounds"
            className="w-full h-full min-h-[280px] object-cover"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-white border border-[#DCE5E3] rounded-xl p-6">
          <h3 className="text-sm font-semibold text-[#152423]">Overnight Hours</h3>
          <p className="mt-2 text-sm text-[#5A6D6B]">
            Check-in begins at{" "}
            <strong className="text-[#152423]">{settings.checkInTime}</strong> and
            check-out is at{" "}
            <strong className="text-[#152423]">{settings.checkOutTime}</strong> the
            following day.
          </p>
        </div>

        <div className="bg-white border border-[#DCE5E3] rounded-xl p-6">
          <h3 className="text-sm font-semibold text-[#152423]">
            Day-Use Cottage Sessions
          </h3>
          <ul className="mt-2 space-y-1 text-sm text-[#5A6D6B] tabular-nums">
            <li>Morning: {dayUseHours.Morning}</li>
            <li>Afternoon: {dayUseHours.Afternoon}</li>
            <li>Night: {dayUseHours.Night}</li>
          </ul>
        </div>

        <div className="bg-white border border-[#DCE5E3] rounded-xl p-6">
          <h3 className="text-sm font-semibold text-[#152423]">Resort Contact</h3>
          <div className="mt-2 space-y-1 text-sm text-[#5A6D6B]">
            {settings.phone && <p className="tabular-nums">{settings.phone}</p>}
            {settings.email && <p>{settings.email}</p>}
            {settings.address && <p className="text-xs pt-1">{settings.address}</p>}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
        <div className="rounded-xl overflow-hidden border border-[#DCE5E3] aspect-[16/9]">
          <SafeImage
            src={RESORT_MEDIA.goldenHour}
            alt="Luckystar Resort at sunset"
            className="w-full h-full object-cover"
          />
        </div>
        <div className="rounded-xl overflow-hidden border border-[#DCE5E3] aspect-[16/9]">
          <SafeImage
            src={RESORT_MEDIA.regularCottage}
            alt="Poolside cottages"
            className="w-full h-full object-cover"
          />
        </div>
      </div>
    </div>
  );
};

export { About };