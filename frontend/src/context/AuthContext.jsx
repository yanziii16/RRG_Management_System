import { createContext, useCallback, useEffect, useState } from "react";
import { extractErrorMessage, TOKEN_STORAGE_KEY } from "../services/api";
import { authService } from "../services/authService";

const AuthContext = createContext(null);

const normalizeUser = (user) => {
  if (!user) return null;

  return {
    ...user,
    name: user.name || user.full_name || user.username,
    role: String(user.role || user.user_role || "")
      .trim()
      .toUpperCase(),
  };
};

const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(() =>
    normalizeUser(authService.getStoredUser())
  );

  const [loading, setLoading] = useState(
    Boolean(localStorage.getItem(TOKEN_STORAGE_KEY))
  );

  const refreshProfile = useCallback(async () => {
    const token = localStorage.getItem(TOKEN_STORAGE_KEY);

    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }

    try {
    const me = await authService.getMe();

    console.log("PROFILE API RESPONSE:", me);

    const normalizedUser = normalizeUser(me?.user || me?.data?.user || me);

    console.log("NORMALIZED PROFILE:", normalizedUser);

    setUser(normalizedUser);
  } catch (err) {
    console.error("Profile verification failed:", err);
    authService.logout();
    setUser(null);
  } finally {
    setLoading(false);
  }
  }); 

  useEffect(() => {
    refreshProfile();
  }, [refreshProfile]);

  const login = async (email, password, expectedRole) => {
    try {
      const res = await authService.login(
        email,
        password,
        expectedRole
      );

      const normalizedUser = normalizeUser(res.user);

      if (!normalizedUser) {
        throw new Error("Login succeeded but no user information was returned.");
      }

      console.log("Authenticated user:", {
        username: normalizedUser.username,
        role: normalizedUser.role,
      });

      setUser(normalizedUser);

      return normalizedUser;
    } catch (err) {
      throw new Error(
        extractErrorMessage(err, "Invalid credentials.")
      );
    }
  };

  const register = async (payload) => {
    try {
      const res = await authService.register(payload);

      const normalizedUser = normalizeUser(res.user);

      if (!normalizedUser) {
        throw new Error("Registration returned no user information.");
      }

      setUser(normalizedUser);

      return normalizedUser;
    } catch (err) {
      throw new Error(
        extractErrorMessage(err, "Unable to create account.")
      );
    }
  };

  const updateProfile = async (payload) => {
    try {
      const updated = await authService.updateProfile(payload);

      const normalizedUser = normalizeUser(updated);

      setUser(normalizedUser);

      return normalizedUser;
    } catch (err) {
      throw new Error(
        extractErrorMessage(err, "Failed to update profile.")
      );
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