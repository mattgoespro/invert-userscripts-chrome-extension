import { Toaster, ToastLevel } from "./toasts.types";

const TOAST_DISMISS_ANIMATION_DURATION = 500;

function getToastContainer() {
  let container = document.querySelector(".ujs-toast-container");

  if (container == null) {
    container = document.createElement("div");
    container.classList.add("ujs-toast-container");
    document.body.appendChild(container);
  }

  return container;
}

function createToast(
  level: ToastLevel,
  message: string,
  options: { duration?: number } = {}
) {
  const { duration = 3000 } = options;
  const toast = document.createElement("div");
  toast.setAttribute("duration", duration.toString());
  toast.classList.add("ujs-toast", `ujs-toast-${level ?? "info"}`);

  const msgSpan = document.createElement("span");
  msgSpan.classList.add("ujs-toast-message");
  msgSpan.innerText = message;

  // Create a close button with the `close` Material Icon
  const dismissBtn = document.createElement("button");
  dismissBtn.classList.add("material-symbols-outlined", "ujs-close-btn");
  dismissBtn.innerText = "close";

  let isDismissing = false;

  const dismiss = () => {
    if (isDismissing) {
      return;
    }

    isDismissing = true;
    toast.classList.add("ujs-toast-dismissing");

    setTimeout(() => {
      toast.remove();
      console.log("Toast removed from page.");
    }, TOAST_DISMISS_ANIMATION_DURATION);
  };

  dismissBtn.addEventListener("click", dismiss);
  setTimeout(dismiss, duration);

  toast.appendChild(msgSpan);
  toast.appendChild(dismissBtn);

  return toast;
}

export function createToaster(toastContainer = getToastContainer()): Toaster {
  return {
    showToast: (
      level: ToastLevel,
      message: string,
      options: { duration?: number } = {}
    ) => {
      const toastElement = createToast(level, message, {
        duration: options.duration,
      });

      toastContainer.appendChild(toastElement);
    },
  };
}
