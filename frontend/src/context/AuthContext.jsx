import { createContext, useCallback, useEffect, useState } from "react";
import {
  extractErrorMessage,
  TOKEN_STORAGE_KEY,
  USER_STORAGE_KEY,
} from "../services/api";
import { authService } from "../services/authService";

const AuthContext = createContext(null);

function getPortalScope() {
  if (typeof window === "undefined") return "default";
  const path = window.location?.pathname || "";
  return path.startsWith("/admin") ? "admin" : "guest";
}

function getScopedTokenKey(scope = getPortalScope()) {
  return `${TOKEN_STORAGE_KEY}_${scope}`;
}

function getScopedUserKey(scope = getPortalScope()) {
  return `${USER_STORAGE_KEY}_${scope}`;
}

const normalizeUser = (user) => {
  if (!user) return null;

  const rawRole = String(user.role || "").trim().toUpperCase();
  const normalizedRole = rawRole === "ADMINISTRATOR" ? "ADMIN" : rawRole;

  return {
    ...user,
    name: user.name || user.full_name || user.username,
    role: normalizedRole,
  };
};

function readActiveToken(scope = getPortalScope()) {
  if (typeof window === "undefined") return null;
  const scopedKey = getScopedTokenKey(scope);
  const scopedToken =
    sessionStorage.getItem(scopedKey) || localStorage.getItem(scopedKey);
  if (scopedToken) return scopedToken;

  const fallbackToken =
    sessionStorage.getItem(TOKEN_STORAGE_KEY) ||
    localStorage.getItem(TOKEN_STORAGE_KEY);
  return fallbackToken || null;
}

function writeActiveToken(token, scope = getPortalScope()) {
  if (typeof window === "undefined") return;
  const scopedKey = getScopedTokenKey(scope);
  if (token) {
    sessionStorage.setItem(scopedKey, token);
    localStorage.setItem(scopedKey, token);
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    sessionStorage.removeItem(scopedKey);
    localStorage.removeItem(scopedKey);
  }
}

function readStoredScopedUser(scope = getPortalScope()) {
  if (typeof window === "undefined") return null;
  const scopedKey = getScopedUserKey(scope);
  try {
    const raw =
      sessionStorage.getItem(scopedKey) ||
      localStorage.getItem(scopedKey) ||
      localStorage.getItem(USER_STORAGE_KEY);
    if (raw) return normalizeUser(JSON.parse(raw));
  } catch (_) {}
  return normalizeUser(authService.getStoredUser());
}

function writeStoredScopedUser(user, scope = getPortalScope()) {
  if (typeof window === "undefined") return;
  const scopedKey = getScopedUserKey(scope);
  if (user) {
    const serialized = JSON.stringify(user);
    sessionStorage.setItem(scopedKey, serialized);
    localStorage.setItem(scopedKey, serialized);
    localStorage.setItem(USER_STORAGE_KEY, serialized);
  } else {
    sessionStorage.removeItem(scopedKey);
    localStorage.removeItem(scopedKey);
    localStorage.removeItem(USER_STORAGE_KEY);
  }
}

const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(() => readStoredScopedUser());

  const [loading, setLoading] = useState(() => Boolean(readActiveToken()));

  const refreshProfile = useCallback(async () => {
    const scope = getPortalScope();
    const token = readActiveToken(scope);

    if (!token) {
      setUser(null);
      writeStoredScopedUser(null, scope);
      setLoading(false);
      return;
    }

    localStorage.setItem(TOKEN_STORAGE_KEY, token);

    try {
      const me = await authService.getMe();
      const normalized = normalizeUser(me);
      setUser(normalized);
      writeStoredScopedUser(normalized, scope);
    } catch (err) {
      console.error("Profile verification failed:", err);
      authService.logout();
      writeActiveToken(null, scope);
      writeStoredScopedUser(null, scope);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshProfile();
  }, [refreshProfile]);

  const login = async (email, password, expectedRole) => {
    try {
      const scope = getPortalScope();
      const res = await authService.login(email, password, expectedRole);
      const normalizedUser = normalizeUser(res.user);

      if (!normalizedUser) {
        throw new Error("Login returned no user information.");
      }

      const token =
        res?.token ||
        res?.accessToken ||
        localStorage.getItem(TOKEN_STORAGE_KEY);
      if (token) {
        writeActiveToken(token, scope);
      }

      setUser(normalizedUser);
      writeStoredScopedUser(normalizedUser, scope);
      return normalizedUser;
    } catch (err) {
      throw new Error(extractErrorMessage(err, "Invalid credentials."));
    }
  };

  const register = async (payload) => {
    try {
      const scope = getPortalScope();
      const res = await authService.register(payload);
      const normalizedUser = normalizeUser(res.user);

      if (!normalizedUser) {
        throw new Error("Registration returned no user information.");
      }

      const token =
        res?.token ||
        res?.accessToken ||
        localStorage.getItem(TOKEN_STORAGE_KEY);
      if (token) {
        writeActiveToken(token, scope);
      }

      setUser(normalizedUser);
      writeStoredScopedUser(normalizedUser, scope);
      return normalizedUser;
    } catch (err) {
      throw new Error(extractErrorMessage(err, "Unable to create account."));
    }
  };

  const updateProfile = async (payload) => {
    try {
      const scope = getPortalScope();
      const updated = await authService.updateProfile(payload);
      const normalizedUser = normalizeUser(updated);
      setUser(normalizedUser);
      writeStoredScopedUser(normalizedUser, scope);
      return normalizedUser;
    } catch (err) {
      throw new Error(extractErrorMessage(err, "Failed to update profile."));
    }
  };

  const logout = () => {
    const scope = getPortalScope();
    authService.logout();
    writeActiveToken(null, scope);
    writeStoredScopedUser(null, scope);
    setUser(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAuthenticated: Boolean(user),
        isAdmin: user?.role === "ADMIN" || user?.role === "STAFF",
        isGuest: user?.role === "GUEST",
        login,
        register,
        logout,
        refreshProfile,
        updateProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export { AuthContext, AuthProvider };