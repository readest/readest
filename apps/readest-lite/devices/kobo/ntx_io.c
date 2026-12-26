// ntx_io COMMAND VALUE: a request to the driver of a Kobo's board, which has no other way to be asked.
// power.sh and run.sh use it to cut the power of the Wi-Fi (208) and Bluetooth (126) chips.
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/ioctl.h>

int main(int argc, char** argv)
{
	if (argc != 3) {
		return 2;
	}
	int fd = open("/dev/ntx_io", O_RDWR);
	if (fd < 0 || ioctl(fd, atoi(argv[1]), atoi(argv[2])) < 0) {
		perror("ntx_io");
		return 1;
	}
	return 0;
}
