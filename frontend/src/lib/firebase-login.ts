import { initializeApp } from "firebase/app";
import { GoogleAuthProvider, initializeAuth, inMemoryPersistence, browserPopupRedirectResolver, signInWithPopup, signOut } from "firebase/auth";
import config from "./firebase-config.json";

const app = initializeApp(config, "ClinicVaani");
const auth = initializeAuth(app, { persistence: inMemoryPersistence, popupRedirectResolver: browserPopupRedirectResolver });
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" });

export async function googleCredential() {
  const { user } = await signInWithPopup(auth, provider);
  try {
    return await user.getIdToken();
  } finally {
    await signOut(auth);
  }
}
