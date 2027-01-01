/**
 * @author Jens-Martin Loebel
 */
export default class YLUser {
	constructor(model) {
		this.model = model;		
	}
	
	get id() {
		return this.model.id;
	}
	
	get email() {
		return this.model.email;
	}
	set email(email) {
		this.model.email = email;
	}

	get firstName() {
		return this.model.firstName;
	}
	set firstName(firstName) {
		this.model.firstName = firstName;
	}

	get lastName() {
		return this.model.lastName;
	}
	set lastName(lastName) {
		this.model.lastName = lastName;
	}

	get password() {
		return this.model.password;
	}
	set password(password) {
		this.model.password = password;
	}

	get userName() {
		return this.model.userName;
	}
	set userName(userName) {
		this.model.userName = userName;
	}

}