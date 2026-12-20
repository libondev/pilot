package main

import (
	"fmt"
	"os"
)

func main() {
	secret := os.Getenv("PILOT_SSH_SECRET")
	if secret == "" {
		os.Exit(1)
	}
	fmt.Fprintln(os.Stdout, secret)
}
