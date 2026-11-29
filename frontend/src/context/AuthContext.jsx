import { createContext, useCallback, useEffect, useState } from "react";
import { extractErrorMessage, TOKEN_STORAGE_KEY } from "../services/api";
import { authService } from "../services/authService";

const AuthContext = createContext(null);

const AuthProvider = ({ children }) => {
  const normalizeUser = (user) =>
  user
    ? {
        ...user,
        name: user.name || user.full_name,
        role: String(user.role || "").toUpperCase(),
      }
    : null;

  const [user, setUser] = useState(() =>
    normalizeUser(authService.getStoredUser())
  );
  const [loading, setLoading] = useState(Boolean(localStorage.getItem(TOKEN_STORAGE_KEY)));

  const refreshProfile = useCallback(async () => {
    const token = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const me = await authService.getMe();
      setUser(normalizeUser(me));
    } catch {
      authService.logout();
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
      const res = await authService.login(email, password, expectedRole);
      const normalizedUser = normalizeUser(res.user);
    setUser(normalizedUser);
    return normalizedUser;
    } catch (err) {
      throw new Error(extractErrorMessage(err, "Invalid credentials."));
    }
  };

  const register = async (payload) => {
    try {  
      const normalizedUser = normalizeUser(res.user);
      setUser(normalizedUser);
      return normalizedUser;
    } catch (err) {
      throw new Error(extractErrorMessage(err, "Unable to create account."));
    }
  };

  const updateProfile = async (payload) => {
    try {
      const updated = await authService.updateProfile(payload);
      setUser(updated);
      return updated;
    } catch (err) {
      throw new Error(extractErrorMessage(err, "Failed to update profile."));
    }
  };

  const logout = () => {
    authService.logout();
    setUser(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAuthenticated: Boolean(user),
        isAdmin: user?.role === "ADMIN",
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