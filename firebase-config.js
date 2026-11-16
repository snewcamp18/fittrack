// Cloud sync settings. FitTrack shares the Sample Keys Firebase project (sample-keys-212ed) and its sign-in,
// so the same account works in both apps. Set FT_FIREBASE_CONFIG to null to run FitTrack without sync.
// These values identify the project; they are not secrets. Access is controlled by the database rules in
// Sample Keys/firestore.rules (the FitTrack section), which apply to the whole project.
window.FT_FIREBASE_CONFIG = {
  apiKey: "AIzaSyD_c9vcQ2J_rVrJs8zB8cB9VbdCE9X86gU",
  authDomain: "sample-keys-212ed.firebaseapp.com",
  projectId: "sample-keys-212ed",
  storageBucket: "sample-keys-212ed.firebasestorage.app",
  messagingSenderId: "958768837641",
  appId: "1:958768837641:web:392aa57fad2836d49e74d8"
};

// App Check: the same Fraud Defense (reCAPTCHA Enterprise) site key as Sample Keys; it covers snewcamp18.github.io.
window.FT_APPCHECK_SITE_KEY = "6Lejee0tAAAAAKKa66pNDmolArxynP8-V-prspYs";
