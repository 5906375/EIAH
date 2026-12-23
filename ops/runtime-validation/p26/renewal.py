"""Validade temporal de evidências locais, sem iniciar ciclos de renovação."""
import time

LIMIT = 35


def clock():
    if not hasattr(time, "CLOCK_BOOTTIME"):
        raise RuntimeError("PROOF_CLOCK_UNAVAILABLE")
    return time.clock_gettime(time.CLOCK_BOOTTIME)


def age_valid(state, boot, max_age=LIMIT):
    if state.get("proof_clock") == "CLOCK_BOOTTIME":
        if not boot or state.get("proof_boot_id") != boot:
            raise RuntimeError("PROOF_BOOT_CHANGED")
        age = clock() - state["proof_started_boottime"]
    elif "proof_clock" not in state:
        # Formato legado com instante Unix.
        age = time.time() - state["checked_epoch"]
    else:
        raise RuntimeError("PROOF_CLOCK_UNAVAILABLE")
    if not 0 <= age < min(max_age, LIMIT):
        raise RuntimeError("KERNEL_PROOF_STALE")
    return age
