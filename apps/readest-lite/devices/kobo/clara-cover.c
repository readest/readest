// Called once after Lite stops painting. Lite keeps its own copy of the page for wake.
#include <fbink.h>
#include <sys/resource.h>

int main(int argc, char **argv) {
    if (argc != 2) return 1;
    // Bound memory use when decoding a malformed or unusually large cover.
    const struct rlimit limit = {96 * 1024 * 1024, 96 * 1024 * 1024};
    if (setrlimit(RLIMIT_AS, &limit) != 0) return 1;

    const FBInkConfig config = {
        .is_quiet = true,
        .is_cleared = true,
        .is_flashing = true,
        .sw_dithering = true,
        .halign = CENTER,
        .valign = CENTER,
        .scaled_width = -2, // Fit the viewport, preserving aspect ratio.
    };
    int fd = fbink_open();
    if (fd < 0) return 1;
    int result = fbink_init(fd, &config);
    if (result == 0) result = fbink_print_image(fd, argv[1], 0, 0, &config);
    if (result == 0) fbink_wait_for_complete(fd, LAST_MARKER);
    fbink_close(fd);
    return result != 0;
}
